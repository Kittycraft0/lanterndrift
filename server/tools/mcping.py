import socket, struct, json, sys, time
def varint(n):
    out=b""
    while True:
        b=n&0x7F; n>>=7
        out+=bytes([b|(0x80 if n else 0)])
        if not n: return out
def readvar(s):
    n=sh=0
    while True:
        c=s.recv(1)
        if not c: raise EOFError("connection closed by server")
        b=c[0]; n|=(b&0x7F)<<sh; sh+=7
        if not b&0x80: return n
def ping(host, port, proto=775):
    v=host.encode(); t=time.time()
    s=socket.create_connection((host,port),timeout=10)
    hs=varint(0)+varint(proto)+varint(len(v))+v+struct.pack(">H",port)+varint(1)
    s.sendall(varint(len(hs))+hs); s.sendall(b"\x01\x00")
    readvar(s); readvar(s); ln=readvar(s); d=b""
    while len(d)<ln: d+=s.recv(ln-len(d))
    j=json.loads(d); j.pop("favicon",None)
    p=j.get("players",{})
    return f"{(time.time()-t)*1000:.0f}ms  {j['version']['name']}  {p.get('online')}/{p.get('max')} online"
for a in sys.argv[1:]:
    h,p=a.rsplit(":",1)
    try: print(a,"->",ping(h,int(p)))
    except Exception as e: print(a,"-> ERROR",type(e).__name__,e)
