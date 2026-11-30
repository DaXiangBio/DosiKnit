"""Dose-aware prediction for chemically modified siRNA duplexes."""
__version__ = '0.1.0'


def predict(request, **resource_options):
    """Predict a normalized JSON-style request on CPU; return full-precision results.

    For repeated calls, reuse ``dosiknit.engine.PredictionEngine`` directly.
    Resource options: weights_dir, rnafm_path, cache_dir.
    """
    from .engine import PredictionEngine
    from .schema import normalize_request
    return PredictionEngine(**resource_options).predict(normalize_request(request))
