"""Full-precision CSV output shared by the CLI and web server."""
import csv
import io
from .schema import modifications_text, safe_cell


def result_csv(result):
    stream = io.StringIO(newline='')
    fields = ['candidate_id','name','dose_nM','predicted_inhibition_pct','guide_sequence',
              'passenger_sequence','guide_modifications','passenger_modifications',
              'model_version','source','coverage_notes']
    writer = csv.DictWriter(stream, fieldnames=fields)
    writer.writeheader()
    for row in result['candidates']:
        candidate = row['candidate']
        for dose, prediction in zip(result['doses_nM'], row['predictions_pct']):
            writer.writerow(dict(
                candidate_id=row['id'], name=safe_cell(row['name']), dose_nM=dose,
                predicted_inhibition_pct=prediction,
                guide_sequence=candidate['guide']['sequence'],
                passenger_sequence=candidate['passenger']['sequence'],
                guide_modifications=modifications_text(candidate['guide']),
                passenger_modifications=modifications_text(candidate['passenger']),
                model_version=result['model_version'], source=result['source'],
                coverage_notes=' | '.join(w['message'] for w in row['warnings'])))
    return stream.getvalue()
