import os
import sys
import tempfile

HERE = os.path.dirname(__file__)
sys.path.insert(0, os.path.join(HERE, "..", "app"))

_db = tempfile.NamedTemporaryFile(suffix=".db", delete=False)
os.environ.update({
    "DATABASE_URL":   f"sqlite:///{_db.name}",
    "SECRET_KEY":     "test-secret-key-0123456789abcdef",
    "ADMIN_PASSWORD": "correct-horse-battery",
    "COOKIE_SECURE":  "0",
    "TRUSTED_PROXIES": "0",
})
