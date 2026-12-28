# The mailbox of DaFeiYu, for PythonAnywhere: mysite/flask_app.py
#
# WeChat can only deliver messages to an address on the internet, and a PC at home
# has none. So WeChat drops them here, and the PC comes to pick them up. A message
# is deleted once the PC has it.

import contextlib
import hashlib
import hmac
import os
import sqlite3
import time

from flask import Flask, Response, abort, jsonify, request

TOKEN = "__TOKEN__"  # the Token you type into the WeChat page
KEY = "__KEY__"  # only your PC knows this one
BOX = os.path.join(os.path.dirname(os.path.abspath(__file__)), "mailbox.db")
THREE_DAYS = 3 * 24 * 3600 * 1000

app = Flask(__name__)


@contextlib.contextmanager
def box():
    db = sqlite3.connect(BOX, timeout=4, isolation_level=None)
    try:
        db.execute("begin immediate")  # one at a time, or two messages could get the same number
        db.execute("create table if not exists mail (n integer primary key, xml text)")
        db.execute("create table if not exists seen (what text primary key, at integer)")
        yield db
        db.execute("commit")
    finally:
        db.close()


def now():
    return int(time.time() * 1000)


def is_wechat():
    parts = sorted([TOKEN, request.args.get("timestamp", ""), request.args.get("nonce", "")])
    signature = hashlib.sha1("".join(parts).encode()).hexdigest()
    return hmac.compare_digest(signature.encode(), request.args.get("signature", "").encode())


@app.route("/wx", methods=["GET", "POST"])
def wx():
    if not is_wechat():
        abort(403)
    with box() as db:
        if request.method == "GET":  # WeChat checks the address
            db.execute("replace into seen values ('wechat', ?)", (now(),))
            return Response(request.args.get("echostr", ""), mimetype="text/plain")
        last = db.execute("select coalesce(max(n), 0) from mail").fetchone()[0]
        db.execute("insert into mail values (?, ?)", (max(now(), last + 1), request.get_data(as_text=True)))
        db.execute("delete from mail where n < ?", (now() - THREE_DAYS,))
    return "success"


@app.route("/pull")
def pull():
    if not hmac.compare_digest(request.headers.get("Authorization", "").encode(), ("Bearer " + KEY).encode()):
        abort(403)
    with box() as db:
        db.execute("delete from mail where n <= ?", (request.args.get("after", 0, type=int),))
        mail = db.execute("select n, xml from mail order by n limit 50").fetchall()
        seen = db.execute("select at from seen where what = 'wechat'").fetchone()
    return jsonify(mail=[{"n": n, "xml": xml} for n, xml in mail], checked=seen[0] if seen else 0)
