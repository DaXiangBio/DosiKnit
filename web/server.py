"""Local-only web application with a single serialized inference worker."""
import argparse
import sys
from pathlib import Path
from dosiknit.config import configure_runtime, resource_paths, PACKAGE_DIR, cpu_affinity
APP_ROOT=Path(__file__).resolve().parent
RUNTIME=resource_paths()["cache"]
configure_runtime()
sys.dont_write_bytecode=True
import json,csv,io,uuid,time,threading,queue,traceback,logging,signal,os
from datetime import datetime,timezone
from http.server import ThreadingHTTPServer,BaseHTTPRequestHandler
from urllib.parse import urlsplit, parse_qs
from .literature import find_genes, search_literature
from .screening import screen_request
from dosiknit.schema import CATALOG,InputError,normalize_request,normalize_candidate,import_csv,candidates_csv,modifications_text,safe_cell


def now():return datetime.now(timezone.utc).isoformat()
def save_json(path,obj):
    path.parent.mkdir(parents=True,exist_ok=True);tmp=path.with_suffix('.tmp')
    tmp.write_text(json.dumps(obj,ensure_ascii=False,allow_nan=False));tmp.replace(path)


class Jobs:
    def __init__(self,device):
        self.device=device;self.status='loading';self.error=None;self.queue=queue.Queue(maxsize=8)
        self.jobs={};self.lock=threading.Lock();self.version=json.loads((PACKAGE_DIR/'data/model_manifest.json').read_text())['version']
        self.thread=threading.Thread(target=self.run,daemon=True,name='cpu-inference');self.thread.start()

    def run(self):
        try:
            from dosiknit.engine import PredictionEngine
            self.engine=PredictionEngine(self.device);self.status='ready'
            logging.info('Frozen ensemble ready on %s',self.device)
        except Exception:
            self.status='unavailable';self.error=str(sys.exc_info()[1])
            logging.exception('Model initialization failed');return
        while True:
            job_id,request=self.queue.get()
            try:
                self.update(job_id,status='running',started_at=now())
                def progress(stage,percent,message):self.update(job_id,stage=stage,progress=round(percent,1),message=message)
                result=self.engine.predict(request,progress)
                self.update(job_id,status='complete',progress=100,result=result,completed_at=now())
            except Exception:
                logging.exception('Prediction job %s failed',job_id)
                self.update(job_id,status='failed',error='Prediction failed. The input was retained; inspect the server log.',completed_at=now())
            finally:self.queue.task_done()

    def update(self,ident,**values):
        with self.lock:
            self.jobs[ident].update(values)
            save_json(RUNTIME/'jobs'/f'{ident}.json',self.jobs[ident])

    def submit(self,request):
        if self.status!='ready':raise InputError('Model is still loading.' if self.status=='loading' else self.error)
        with self.lock:
            if self.queue.full():raise InputError('The local prediction queue is full; wait for the current jobs to finish.')
            ident=uuid.uuid4().hex
            self.jobs[ident]=dict(id=ident,status='queued',progress=0,stage='queued',message='Waiting for CPU inference',created_at=now(),request=request,model_version=self.version)
            save_json(RUNTIME/'jobs'/f'{ident}.json',self.jobs[ident])
            self.queue.put_nowait((ident,request))
            return ident

    def get(self,ident):
        if len(ident)!=32 or any(c not in '0123456789abcdef' for c in ident):return None
        with self.lock:
            if ident in self.jobs:return json.loads(json.dumps(self.jobs[ident]))
        path=RUNTIME/'jobs'/f'{ident}.json'
        if path.is_file():
            job=json.loads(path.read_text())
            if job['status'] in ['queued','running']:job.update(status='failed',error='Server restarted before this job finished. Submit the saved inputs again.')
            return job
        return None


from dosiknit.export import result_csv

class Handler(BaseHTTPRequestHandler):
    server_version='DosiKnit/0.1.0'
    def send(self,status,body,ctype='application/json; charset=utf-8',filename=None):
        if isinstance(body,(dict,list)):body=json.dumps(body,ensure_ascii=False,allow_nan=False)
        if isinstance(body,str):body=body.encode()
        self.send_response(status);self.send_header('Content-Type',ctype);self.send_header('Content-Length',str(len(body)))
        self.send_header('Cache-Control','no-store');self.send_header('X-Content-Type-Options','nosniff')
        self.send_header('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; object-src 'none'; frame-ancestors 'none'")
        if filename:self.send_header('Content-Disposition',f'attachment; filename="{filename}"')
        self.end_headers();self.wfile.write(body)

    def do_GET(self):
        path=urlsplit(self.path).path
        if path=='/api/health':return self.send(200,dict(status=self.server.jobs.status,model_version=self.server.jobs.version,device='cpu',physical_gpu=None,cpu_affinity=cpu_affinity(),torch_threads=4,max_cpu_cores=20,error=self.server.jobs.error,features=['seed_predictions_pct','mane_screen_v1'],pending_jobs=self.server.jobs.queue.unfinished_tasks))
        if path in ('/api/genes', '/api/literature'):
            query = parse_qs(urlsplit(self.path).query).get('q',[''])[0]
            try:
                data = find_genes(query) if path == '/api/genes' else search_literature(query)
            except ValueError as exc:
                return self.send(400, {'error':str(exc)})
            return self.send(200, data)
        if path=='/api/catalog':return self.send(200,CATALOG)
        if path=='/api/example':
            source=json.loads((PACKAGE_DIR/'data/archived_example.json').read_text())
            candidates=[normalize_candidate(dict(c,name=c['display_id'])) for c in source['candidates']]
            # Inputs only. The browser must request live predictions, never substitute archived outputs.
            return self.send(200,dict(candidates=candidates,description='Four APOC3 chemistry variants; no predictions preloaded.'))
        if path=='/api/template.csv':
            sample=normalize_candidate(dict(id='example',name='My candidate',guide={'sequence':'CAAAUCCCAGAACUCAGAGUU'},passenger={'sequence':'CUCUGAGUUCUGGGAUUUGUU'}))
            return self.send(200,candidates_csv([sample]),'text/csv; charset=utf-8','candidate_template.csv')
        if path.startswith('/api/jobs/'):
            parts=path.split('/');job=self.server.jobs.get(parts[3])
            if job is None:return self.send(404,{'error':'Job not found.'})
            if len(parts)==5 and parts[4]=='export.csv':
                if job['status']!='complete':return self.send(409,{'error':'Prediction is not complete.'})
                return self.send(200,result_csv(job['result']),'text/csv; charset=utf-8','predictions.csv')
            return self.send(200,job)
        files={'/':('index.html','text/html; charset=utf-8'),'/app.js':('app.js','text/javascript; charset=utf-8'),'/style.css':('style.css','text/css; charset=utf-8')}
        files.update({'/review.js':('review.js','text/javascript; charset=utf-8'),'/review.css':('review.css','text/css; charset=utf-8')})
        if path in files:
            name,ctype=files[path];return self.send(200,(APP_ROOT/'static'/name).read_bytes(),ctype)
        return self.send(404,{'error':'Not found.'})

    def do_POST(self):
        origin=self.headers.get('Origin')
        if origin and urlsplit(origin).netloc!=self.headers.get('Host'):return self.send(403,{'error':'Cross-origin requests are not accepted.'})
        try:
            length=int(self.headers.get('Content-Length','0'))
            if not 0<length<=2_000_000:raise InputError('Request size must be between 1 byte and 2 MB.')
            body=json.loads(self.rfile.read(length))
            path=urlsplit(self.path).path
            if path=='/api/screening':
                try:
                    result=screen_request(body)
                except RuntimeError as exc:
                    return self.send(429,{'error':str(exc)})
                return self.send(200,result)
            if path=='/api/validate':
                request=normalize_request(body)
                return self.send(200,request)
            if path=='/api/import':return self.send(200,{'candidates':import_csv(body.get('csv'))})
            if path=='/api/predict':
                request=normalize_request(body);ident=self.server.jobs.submit(request)
                return self.send(202,{'job_id':ident})
            return self.send(404,{'error':'Not found.'})
        except (InputError,ValueError,TypeError,UnicodeDecodeError,AttributeError) as exc:return self.send(400,{'error':str(exc)})
        except Exception:
            logging.exception('Request failed');return self.send(500,{'error':'Local service error; inspect the server log.'})

    def log_message(self,fmt,*args):logging.info('%s %s',self.client_address[0],fmt%args)


def main(argv=None):
    parser=argparse.ArgumentParser();parser.add_argument('--port',type=int,default=8765);parser.add_argument('--device',choices=['cpu'],default='cpu');args=parser.parse_args(argv)
    logging.basicConfig(level=logging.INFO,format='%(asctime)s %(levelname)s %(message)s')
    server=ThreadingHTTPServer(('127.0.0.1',args.port),Handler);server.daemon_threads=True
    args.port=server.server_address[1]
    server.jobs=Jobs(args.device)
    save_json(RUNTIME/'server.json',dict(pid=os.getpid(),port=args.port,url=f'http://127.0.0.1:{args.port}',started_at=now(),device=args.device,cpu_affinity=cpu_affinity()))
    print(f'Local application: http://127.0.0.1:{args.port}',flush=True)
    try:server.serve_forever(poll_interval=.3)
    except KeyboardInterrupt:pass
    finally:server.server_close()


if __name__=='__main__':main()
