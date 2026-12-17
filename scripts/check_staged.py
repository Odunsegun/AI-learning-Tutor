"""Check the Git index before publishing the tutor. Report paths, never secret values."""

import io
import os
from pathlib import PurePosixPath
import re
import subprocess

from dotenv import dotenv_values


CREDENTIAL = re.compile(
    rb"sk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{20,}"
    rb"|gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}"
    rb"|\b(?:AKIA|ASIA)[A-Z0-9]{16}\b"
    rb"|-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----"
)
PRIVATE_FILE = re.compile(r"(?:\.(?:sqlite3?|db)(?:-.*)?|\.(?:pem|key|p12|pfx))$", re.I)


def main():
    root = subprocess.check_output(["git", "rev-parse", "--show-toplevel"], text=True).rstrip()
    os.chdir(root)
    paths = subprocess.check_output(["git", "ls-files", "--cached", "-z"]).split(b"\0")
    keys = [v.encode() for v in (os.getenv("OPENAI_API_KEY"), dotenv_values(".env").get("OPENAI_API_KEY"))
            if v and len(v) >= 16]
    blocked = False
    for raw in filter(None, paths):
        name = os.fsdecode(raw)
        path = PurePosixPath(name.lower())
        if (path.name == ".env" or (path.name.startswith(".env.") and name != ".env.example")
                or PRIVATE_FILE.search(path.name) or path.name == "user_data.json"
                or {".aws", ".ssh", "legacy-backups"}.intersection(path.parts)):
            print("Private file in index:", name)
            blocked = True
            continue
        data = subprocess.check_output(["git", "show", ":" + name])
        if name == ".env.example":
            template = dotenv_values(stream=io.StringIO(data.decode("utf-8-sig")), interpolate=False)
            if template.get("OPENAI_API_KEY") != "":
                print("The staged .env.example must contain an empty OPENAI_API_KEY= line.")
                blocked = True
        if CREDENTIAL.search(data) or any(key in data for key in keys):
            print("Possible credential in index:", name)
            blocked = True
    if blocked:
        return 1
    print("Staged snapshot passed the tutor's private-file and credential checks.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
