"""Stdlib persistent HTTP/HTTPS connection pool with automatic reconnect on stale sockets."""
import http.client, json, ssl, threading, urllib.error, urllib.parse

_SSL_CTX = ssl.create_default_context()


class HttpPool:
    """Thread-safe per-(scheme, host, port) Keep-Alive pool using Python's stdlib http.client."""

    def __init__(self, max_per_host=4):
        self._lock = threading.Lock()
        self._idle = {}  # (scheme, host, port) -> [conn, ...]
        self._max_per_host = max_per_host

    def _borrow(self, scheme, host, port, timeout):
        key = (scheme, host, port)
        with self._lock:
            lst = self._idle.get(key)
            if lst:
                conn = lst.pop()
                conn.timeout = timeout
                if conn.sock is not None:
                    conn.sock.settimeout(timeout)
                return conn
        if scheme == "https":
            return http.client.HTTPSConnection(host, port, timeout=timeout, context=_SSL_CTX)
        return http.client.HTTPConnection(host, port, timeout=timeout)

    def _release(self, scheme, host, port, conn):
        key = (scheme, host, port)
        with self._lock:
            lst = self._idle.setdefault(key, [])
            if len(lst) < self._max_per_host:
                lst.append(conn)
                return
        try:
            conn.close()
        except Exception:
            pass

    def close_all(self):
        with self._lock:
            all_conns = [c for lst in self._idle.values() for c in lst]
            self._idle.clear()
        for c in all_conns:
            try:
                c.close()
            except Exception:
                pass

    def request_bytes(self, url, method="GET", body=None, headers=None, timeout=8, max_bytes=4_000_000):
        """Send an HTTP(S) request reusing a pooled connection; raises urllib.error.HTTPError on 4xx/5xx."""
        parts = urllib.parse.urlsplit(url)
        scheme = parts.scheme.lower()
        if scheme not in ("http", "https") or not parts.hostname:
            raise ValueError(f"unsupported url: {scheme}")
        host = parts.hostname
        port = parts.port or (443 if scheme == "https" else 80)
        target = parts.path or "/"
        if parts.query:
            target += "?" + parts.query
        req_headers = {"Connection": "keep-alive"}
        if headers:
            req_headers.update(headers)

        last_err = None
        for attempt in range(2):
            conn = self._borrow(scheme, host, port, timeout)
            try:
                conn.request(method, target, body=body, headers=req_headers)
                resp = conn.getresponse()
                raw = resp.read(max_bytes + 1)
                status = resp.status
                reason = resp.reason
                resp_headers = resp.headers
                conn_hdr = (resp_headers.get("Connection") or "").lower()
                if len(raw) > max_bytes:
                    raw = raw[:max_bytes]
                    conn.close()
                elif conn_hdr == "close" or resp.will_close:
                    conn.close()
                else:
                    self._release(scheme, host, port, conn)
                if status >= 400:
                    raise urllib.error.HTTPError(url, status, reason, resp_headers, None)
                return status, raw
            except urllib.error.HTTPError:
                raise
            except (http.client.HTTPException, OSError) as e:
                try:
                    conn.close()
                except Exception:
                    pass
                last_err = e
                if attempt == 0:
                    continue
                raise
        raise last_err

    def request_json(self, url, method="GET", body=None, headers=None, timeout=8, max_bytes=4_000_000):
        status, raw = self.request_bytes(url, method=method, body=body, headers=headers,
                                         timeout=timeout, max_bytes=max_bytes)
        if not raw:
            return status, None
        return status, json.loads(raw.decode("utf-8", "replace"))


POOL = HttpPool()
