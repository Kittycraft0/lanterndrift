import socket, struct, sys, time
MAGIC = bytes.fromhex("00ffff00fefefefefdfdfdfd12345678")
for a in sys.argv[1:]:
    h, p = a.rsplit(":", 1)
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); s.settimeout(5)
    t = time.time()
    try:
        s.sendto(b"\x01" + struct.pack(">q", int(t * 1000)) + MAGIC + struct.pack(">q", 1234), (h, int(p)))
        d, _ = s.recvfrom(4096)
        motd = d[35:].decode(errors="replace") if d[:1] == b"\x1c" else repr(d[:40])
        print(f"{a} -> {(time.time()-t)*1000:.0f}ms {motd}")
    except Exception as e:
        print(f"{a} -> ERROR {type(e).__name__} {e}")
