"""Gene lookup and safety-literature search. Only public gene names leave the workstation."""
import csv
import gzip
import json
import re
from functools import lru_cache
from pathlib import Path
from urllib.parse import urlencode, quote
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parent / 'data'
API = 'https://www.ebi.ac.uk/europepmc/webservices/rest/search'

@lru_cache(maxsize=1)
def genes():
    with gzip.open(ROOT / 'hgnc_search.tsv.gz', 'rt', encoding='utf8') as source:
        return {row['symbol']: row for row in csv.DictReader(source, delimiter='\t')}

def find_genes(term):
    term = term.strip().casefold()
    if not 1 <= len(term) <= 100:
        return []
    def rank(row):
        symbol, name = row['symbol'].casefold(), row['name'].casefold()
        aliases = row['aliases'].casefold().split('|')
        if term == symbol: return 0
        if term == name or term in aliases: return 1
        if symbol.startswith(term): return 2
        if name.startswith(term): return 3
        if len(term) >= 3 and term in name: return 4
        return 5
    matches = ((rank(row), row) for row in genes().values())
    ordered = sorted(((i, row) for i, row in matches if i < 5), key=lambda item:(item[0], item[1]['symbol']))
    return [{k:row[k] for k in ('symbol','name')} for _,row in ordered[:12]]

def search_literature(symbol):
    gene = genes().get(symbol.upper())
    if not gene:
        raise ValueError('Select an approved human gene first.')
    terms = [gene['symbol'], gene['name'], *gene['alternate_names'].split('|')[:2]]
    terms = list(dict.fromkeys(t.replace('"', ' ').strip() for t in terms if t.strip()))
    target = ' OR '.join(f'"{t}"' for t in terms)
    query = (f'TITLE_ABS:({target}) AND TITLE_ABS:(siRNA OR RNAi OR "RNA interference" OR "small interfering RNA") '
             'AND TITLE_ABS:(safety OR tolerability OR toxicity OR cytotoxicity OR viability OR "adverse events")')
    params = urlencode(dict(query=query, resultType='lite', format='json', pageSize=10))
    req = Request(API+'?'+params, headers={'Accept':'application/json','User-Agent':'DosiKnit-literature/1.0'})
    data = {'gene':gene['symbol'], 'name':gene['name'], 'url':'https://europepmc.org/search?query='+quote(query),
            'papers':[], 'total':None}
    try:
        with urlopen(req, timeout=26) as response:
            remote=json.load(response)
        data['total']=int(remote['hitCount'])
        unique = {}
        for p in remote['resultList']['result']:
            if not p.get('title') or not p.get('id'): continue
            title = re.sub(r'<[^>]*>', '', p['title'])
            key = re.sub(r'[^\w]+', '', title.casefold())
            if key in unique and (unique[key]['journal'] != 'Preprint' or p['source']=='PPR'):
                continue
            unique[key] = dict(title=title, journal=p.get('journalTitle') or ('Preprint' if p['source']=='PPR' else p['source']),
                                       year=p.get('pubYear',''), doi=p.get('doi',''),
                                       url='https://europepmc.org/article/'+quote(p['source'],safe='')+'/'+quote(p['id'],safe=''))
        data['papers'] = list(unique.values())[:3]
    except (OSError, ValueError, KeyError, TypeError):
        data['unavailable']=True
    return data
