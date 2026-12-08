#!/usr/bin/env python3
"""Loopback OCR service.

Install: python -m pip install -r requirements.txt
Run:     TZH_OCR_TOKEN=<optional-local-token> python tools/ocr-server.py [port]
API:     GET /health ; POST /ocr with {"image": "data:image/png;base64,..."}
The browser client owns preprocessing and result normalization. No accuracy is guaranteed.
"""
from __future__ import annotations

import argparse
import base64
import binascii
import hmac
import io
import json
import os
import re
import socket
import threading
import warnings
from pathlib import Path
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit

MAX_BODY_BYTES = 2 * 1024 * 1024
MAX_IMAGE_BYTES = 1024 * 1024
MAX_PIXELS = 2_000_000
# Origin 白名单：默认放行同源白牌部署的域名族（各校子域前缀不同，不写死）。
# 这些是运营方域名，不是学校子域；新增一个白牌部署时在这里加一条即可。
DEFAULT_ORIGIN_SUFFIXES = ('tuozhikj.com', 'xinghanjjkj.com', 'lingnankeji.com')
# 验证码样本采集（开发调试）：只在客户端开关打开时才会收到请求
SAMPLE_DIR = Path(os.environ.get('TZH_SAMPLE_DIR')
                  or (Path(__file__).resolve().parent / 'captcha-samples' / 'collected'))
MAX_SAMPLES = 500
SAMPLE_ID = re.compile(r'^[A-Za-z0-9_-]{1,64}$')


class InputError(Exception):
    def __init__(self, status: int, message: str):
        self.status, self.message = status, message


def decode_image(body: bytes, content_type: str) -> bytes:
    if content_type == 'application/json':
        try:
            value = json.loads(body)
        except (UnicodeError, ValueError) as error:
            raise InputError(400, 'invalid JSON') from error
        if not isinstance(value, dict) or not isinstance(value.get('image'), str):
            raise InputError(400, 'image must be a base64 string')
        encoded = value['image']
        if encoded.startswith('data:'):
            if ',' not in encoded or ';base64' not in encoded.split(',', 1)[0]:
                raise InputError(400, 'expected a base64 image data URL')
            encoded = encoded.split(',', 1)[1]
        try:
            image = base64.b64decode(encoded, validate=True)
        except (ValueError, binascii.Error) as error:
            raise InputError(400, 'invalid base64') from error
    elif content_type in {'image/png', 'image/jpeg', 'image/webp', 'application/octet-stream'}:
        image = body
    else:
        raise InputError(415, 'unsupported Content-Type')
    if not image:
        raise InputError(400, 'empty image')
    if len(image) > MAX_IMAGE_BYTES:
        raise InputError(413, 'image exceeds 1 MiB')
    return image


def validate_image(image: bytes) -> None:
    from PIL import Image
    try:
        with warnings.catch_warnings():
            warnings.simplefilter('error', Image.DecompressionBombWarning)
            with Image.open(io.BytesIO(image)) as opened:
                if opened.format not in {'PNG', 'JPEG', 'WEBP'}:
                    raise InputError(415, 'unsupported image format')
                width, height = opened.size
                if width <= 0 or height <= 0 or width * height > MAX_PIXELS:
                    raise InputError(413, 'image exceeds pixel limit')
                opened.verify()
    except InputError:
        raise
    except (Image.DecompressionBombWarning, Image.DecompressionBombError) as error:
        raise InputError(413, 'image exceeds pixel limit') from error
    except Exception as error:
        raise InputError(400, 'invalid image data') from error


class OCRServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True

    def __init__(self, address, classifier, token='', origins=frozenset(),
                 origin_suffixes=DEFAULT_ORIGIN_SUFFIXES):
        if address[0] != '127.0.0.1':
            raise ValueError('server must bind to 127.0.0.1')
        self.classifier = classifier
        self.token = token
        self.origins = frozenset(origins)
        self.origin_suffixes = tuple(origin_suffixes)
        self.inference_lock = threading.Lock()
        super().__init__(address, Handler)

    def origin_allowed(self, origin):
        """Origin 是否放行：精确白名单，或主机名落在允许的域后缀下。"""
        if not origin:
            return True                      # 非浏览器请求（curl 等）没有 Origin
        try:
            host = (urlsplit(origin).hostname or '').lower()
        except ValueError:
            return False
        if origin in self.origins:
            return True
        for suffix in self.origin_suffixes:
            suffix = suffix.lower().lstrip('.')
            if host == suffix or host.endswith('.' + suffix):
                return True
        return False


class Handler(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'

    def setup(self):
        super().setup()
        self.connection.settimeout(10)

    def _origin(self):
        return self.headers.get('Origin')

    def _check_request(self, authenticated=True):
        try:
            hostname = urlsplit('http://' + self.headers.get('Host', '')).hostname
        except ValueError:
            hostname = None
        if hostname not in {'127.0.0.1', 'localhost'}:
            raise InputError(403, 'invalid Host')
        if not self.server.origin_allowed(self._origin()):
            raise InputError(403, 'origin not allowed')
        if authenticated and self.server.token:
            provided = self.headers.get('X-OCR-Token', '')
            if not hmac.compare_digest(provided.encode(), self.server.token.encode()):
                raise InputError(401, 'local OCR token required')

    def _send(self, status, payload):
        body = b'' if status == 204 else json.dumps(payload, ensure_ascii=True).encode()
        self.send_response(status)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Cache-Control', 'no-store')
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.send_header('Connection', 'close')
        self.close_connection = True
        origin = self._origin()
        # 只有真实带 Origin 的浏览器请求才回显 CORS 头；curl 等无 Origin 的请求不发
        if origin and self.server.origin_allowed(origin):
            self.send_header('Access-Control-Allow-Origin', origin)
            self.send_header('Vary', 'Origin')
            self.send_header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
            self.send_header('Access-Control-Allow-Headers', 'Content-Type, X-OCR-Token')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        if body:
            self.wfile.write(body)

    def do_OPTIONS(self):
        try:
            self._check_request(authenticated=False)
            if urlsplit(self.path).path != '/ocr':
                raise InputError(404, 'not found')
            self._send(204, {})
        except InputError as error:
            self._send(error.status, {'error': error.message})

    def do_GET(self):
        try:
            self._check_request()
            if urlsplit(self.path).path not in {'/', '/health'}:
                raise InputError(404, 'not found')
            self._send(200, {'ok': True, 'engine': 'ddddocr'})
        except InputError as error:
            self._send(error.status, {'error': error.message})

    def do_POST(self):
        path = urlsplit(self.path).path
        if path == '/samples':
            self._do_sample()
            return
        try:
            self._check_request()
            if path != '/ocr':
                raise InputError(404, 'not found')
            if self.headers.get('Transfer-Encoding'):
                raise InputError(400, 'chunked requests are not supported')
            raw_length = self.headers.get('Content-Length')
            if raw_length is None:
                raise InputError(411, 'Content-Length required')
            try:
                length = int(raw_length)
            except ValueError as error:
                raise InputError(400, 'invalid Content-Length') from error
            if length < 1:
                raise InputError(400, 'empty body')
            if length > MAX_BODY_BYTES:
                raise InputError(413, 'request exceeds 2 MiB')
            body = self.rfile.read(length)
            if len(body) != length:
                raise InputError(400, 'truncated body')
            image = decode_image(body, self.headers.get_content_type())
            validate_image(image)
            if not self.server.inference_lock.acquire(blocking=False):
                raise InputError(429, 'OCR engine busy; retry later')
            try:
                text = self.server.classifier(image)
            finally:
                self.server.inference_lock.release()
            if not isinstance(text, str):
                raise RuntimeError('classifier output is not text')
            self._send(200, {'text': text.upper().strip()})
        except InputError as error:
            self._send(error.status, {'error': error.message})
        except (socket.timeout, TimeoutError):
            self._send(408, {'error': 'request body timed out'})
        except Exception:
            # Do not return engine details, image contents, paths or credentials.
            self._send(500, {'error': 'OCR inference failed'})

    def _do_sample(self):
        """保存一张验证码样本：<id>.png + 追加一行 index.jsonl。

        只做落盘，不参与识别。同 id 再次提交表示状态更新（如 recognized -> rejected）。
        """
        try:
            self._check_request()
            if self.headers.get('Transfer-Encoding'):
                raise InputError(400, 'chunked requests are not supported')
            raw_length = self.headers.get('Content-Length')
            if raw_length is None:
                raise InputError(411, 'Content-Length required')
            try:
                length = int(raw_length)
            except ValueError as error:
                raise InputError(400, 'invalid Content-Length') from error
            if length < 1:
                raise InputError(400, 'empty body')
            if length > MAX_BODY_BYTES:
                raise InputError(413, 'request exceeds 2 MiB')
            body = self.rfile.read(length)
            if len(body) != length:
                raise InputError(400, 'truncated body')
            try:
                record = json.loads(body)
            except (UnicodeError, ValueError) as error:
                raise InputError(400, 'invalid JSON') from error
            if not isinstance(record, dict):
                raise InputError(400, 'expected a JSON object')

            sample_id = str(record.get('id') or '')
            if not SAMPLE_ID.match(sample_id):
                raise InputError(400, 'invalid sample id')

            SAMPLE_DIR.mkdir(parents=True, exist_ok=True)
            image = record.pop('image', '')
            if image:
                if not isinstance(image, str):
                    raise InputError(400, 'image must be a base64 string')
                blob = decode_image(json.dumps({'image': image}).encode(), 'application/json')
                validate_image(blob)
                target = SAMPLE_DIR / (sample_id + '.png')
                target.write_bytes(blob)
                record['file'] = target.name

            entry = {key: record.get(key) for key in
                     ('id', 'predicted', 'source', 'status', 'reason', 'nodeId', 'page', 'at', 'file')}
            with (SAMPLE_DIR / 'index.jsonl').open('a', encoding='utf-8') as handle:
                handle.write(json.dumps(entry, ensure_ascii=False) + '\n')

            images = sorted(SAMPLE_DIR.glob('*.png'), key=lambda f: f.stat().st_mtime)
            for stale in images[:-MAX_SAMPLES]:
                try:
                    stale.unlink()
                except OSError:
                    pass

            self._send(200, {'ok': True, 'id': sample_id, 'dir': str(SAMPLE_DIR), 'total': len(images)})
        except InputError as error:
            self._send(error.status, {'error': error.message})
        except (socket.timeout, TimeoutError):
            self._send(408, {'error': 'request body timed out'})
        except Exception:
            self._send(500, {'error': 'failed to store sample'})

    def log_message(self, *args):
        pass


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('port', nargs='?', type=int, default=8000)
    args = parser.parse_args()
    if not 1 <= args.port <= 65535:
        parser.error('port must be between 1 and 65535')
    try:
        import ddddocr
    except ImportError:
        parser.error('install dependencies with: python -m pip install -r requirements.txt')
    engine = ddddocr.DdddOcr(show_ad=False)
    token = os.environ.get('TZH_OCR_TOKEN', '')
    origins = frozenset(filter(None, os.environ.get('TZH_OCR_ORIGINS', '').split(',')))
    suffixes = DEFAULT_ORIGIN_SUFFIXES + tuple(
        filter(None, os.environ.get('TZH_OCR_ORIGIN_SUFFIXES', '').split(',')))
    server = OCRServer(('127.0.0.1', args.port), engine.classification,
                       token=token, origins=origins, origin_suffixes=suffixes)
    print(f'Local OCR ready: http://127.0.0.1:{args.port}/ocr', flush=True)
    print('Token protection: ' + ('enabled' if token else 'disabled (set TZH_OCR_TOKEN to enable)'), flush=True)
    print('Sample capture: ' + str(SAMPLE_DIR), flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == '__main__':
    main()
