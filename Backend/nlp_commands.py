"""
Backward-compatibility shim.

This module used to define LocalNLP directly. The implementation was moved to
`nlp/local_nlp.py`. Import LocalNLP from there to keep existing imports working.

Prefer updating your imports to:
    from nlp.local_nlp import LocalNLP
"""

from nlp.local_nlp import LocalNLP  # re-export

__all__ = ["LocalNLP"]

if __name__ == "__main__":
    # Simple smoke test
    nlp = LocalNLP()
    cmds = [
        "show playback from 9 am to 10 am",
        "move camera 2 left",
        "playback from 8.1am to 9am camera 1",
    ]
    for c in cmds:
        res = nlp.predict_intent(c)
        print("-", c)
        print(res)
