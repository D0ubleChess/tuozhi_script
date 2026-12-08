"""Offline HTTP boundary tests; the classifier is a stub, not a measured OCR engine."""
import base64
import http.client
import importlib.util
import io
import json
from pathlib import Path
import threading
import unittest

import os
import tempfile

MODULE_PATH = Path(__file__).resolve().parents[1] / 'tools' / 'ocr-server.py'
SAMPLE_DIR = Path(tempfile.mkdtemp(prefix='tzh-samples-'))
os.environ['TZH_SAMPLE_DIR'] = str(SAMPLE_DIR)
spec = importlib.util.spec_from_file_location('ocr_server', MODULE_PATH)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class OCRBoundaryTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.calls = []
        def classifier(image):
            cls.calls.append(image)
            return 'ab12'
        cls.server = module.OCRServer(('127.0.0.1', 0), classifier, token='local-test-token')
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()
        cls.port = cls.server.server_port
        cls.image = (Path(__file__).parent / 'captcha-sample.png').read_bytes()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()
        cls.thread.join(timeout=5)

    def request(self, method, path='/ocr', body=None, headers=None, token=True):
        connection = http.client.HTTPConnection('127.0.0.1', self.port, timeout=5)
        headers = dict(headers or {})
        if token:
            headers['X-OCR-Token'] = 'local-test-token'
        connection.request(method, path, body=body, headers=headers)
        response = connection.getresponse()
        data = response.read()
        result = response.status, dict(response.getheaders()), json.loads(data) if data else None
        connection.close()
        return result

    def test_health_requires_token(self):
        self.assertEqual(self.request('GET', '/health', token=False)[0], 401)
        self.assertEqual(self.request('GET', '/health')[2]['ok'], True)

    def test_json_image(self):
        body = json.dumps({'image': 'data:image/png;base64,' + base64.b64encode(self.image).decode()})
        status, headers, payload = self.request('POST', body=body, headers={'Content-Type': 'application/json'})
        self.assertEqual(status, 200)
        self.assertEqual(payload, {'text': 'AB12'})
        self.assertNotIn('Access-Control-Allow-Origin', headers)

    def test_raw_image(self):
        self.assertEqual(self.request('POST', body=self.image, headers={'Content-Type': 'image/png'})[0], 200)

    def test_invalid_json_and_base64(self):
        for body in ['not JSON', '[]', '{"image":123}', '{"image":"%%%"}']:
            with self.subTest(body=body):
                self.assertEqual(self.request('POST', body=body, headers={'Content-Type': 'application/json'})[0], 400)

    def test_invalid_image(self):
        self.assertEqual(self.request('POST', body=b'not an image', headers={'Content-Type': 'image/png'})[0], 400)

    def test_body_limit(self):
        connection = http.client.HTTPConnection('127.0.0.1', self.port, timeout=5)
        connection.putrequest('POST', '/ocr')
        connection.putheader('X-OCR-Token', 'local-test-token')
        connection.putheader('Content-Type', 'application/json')
        connection.putheader('Content-Length', str(module.MAX_BODY_BYTES + 1))
        connection.endheaders()
        response = connection.getresponse()
        self.assertEqual(response.status, 413)
        response.read()
        connection.close()

    def test_pixel_limit(self):
        from PIL import Image
        buffer = io.BytesIO()
        Image.new('RGB', (2000, 2000)).save(buffer, 'PNG')
        self.assertEqual(self.request('POST', body=buffer.getvalue(), headers={'Content-Type': 'image/png'})[0], 413)

    def test_host_and_origin(self):
        self.assertEqual(self.request('GET', '/health', headers={'Host': 'attacker.example'})[0], 403)
        self.assertEqual(self.request('GET', '/health', headers={'Origin': 'https://attacker.example'})[0], 403)
        origin = 'https://demo.tuozhikj.com'
        status, headers, _ = self.request('GET', '/health', headers={'Origin': origin})
        self.assertEqual(status, 200)
        self.assertEqual(headers['Access-Control-Allow-Origin'], origin)

    def test_origin_suffix_matching(self):
        # 任意子域都放行：各校子域前缀不同，不写死
        for origin in ('https://demo.tuozhikj.com', 'https://another-school.tuozhikj.com',
                       'https://demo.xinghanjjkj.com', 'https://another-tenant.xinghanjjkj.com',
                       'https://demo.lingnankeji.com', 'https://another-tenant.lingnankeji.com',
                       'https://a.b.tuozhikj.com', 'https://tuozhikj.com'):
            with self.subTest(origin=origin):
                self.assertEqual(self.request('GET', '/health', headers={'Origin': origin})[0], 200)
        # 后缀伪装必须拒绝（eviltuozhikj.com 不是 tuozhikj.com 的子域）
        for origin in ('https://eviltuozhikj.com', 'https://tuozhikj.com.evil.example',
                       'https://evilxinghanjjkj.com', 'https://xinghanjjkj.com.evil.example',
                       'https://evillingnankeji.com', 'https://lingnankeji.com.evil.example',
                       'https://attacker.example'):
            with self.subTest(origin=origin):
                self.assertEqual(self.request('GET', '/health', headers={'Origin': origin})[0], 403)

    def test_preflight(self):
        status, headers, _ = self.request('OPTIONS', token=False,
                                          headers={'Origin': 'https://demo.tuozhikj.com'})
        self.assertEqual(status, 204)
        self.assertIn('X-OCR-Token', headers['Access-Control-Allow-Headers'])

    def test_unknown_route(self):
        self.assertEqual(self.request('GET', '/unknown')[0], 404)
        self.assertEqual(self.request('POST', '/unknown', body=b'x')[0], 404)

    def test_inference_error_has_no_internal_details(self):
        previous = self.server.classifier
        def broken(_):
            raise RuntimeError('SECRET internal-path test')
        self.server.classifier = broken
        try:
            status, _, result = self.request('POST', body=self.image, headers={'Content-Type': 'image/png'})
            self.assertEqual(status, 500)
            self.assertNotIn('SECRET', str(result))
        finally:
            self.server.classifier = previous

    def test_busy_engine(self):
        self.server.inference_lock.acquire()
        try:
            self.assertEqual(self.request('POST', body=self.image, headers={'Content-Type': 'image/png'})[0], 429)
        finally:
            self.server.inference_lock.release()


class SampleCaptureTests(unittest.TestCase):
    """样本端点只负责落盘，不参与识别。"""

    @classmethod
    def setUpClass(cls):
        cls.server = module.OCRServer(('127.0.0.1', 0), lambda _: 'AB12', token='local-test-token')
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()
        cls.port = cls.server.server_port
        cls.image = (Path(__file__).parent / 'captcha-sample.png').read_bytes()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()
        cls.thread.join(timeout=5)

    def post(self, payload, token=True):
        connection = http.client.HTTPConnection('127.0.0.1', self.port, timeout=5)
        headers = {'Content-Type': 'application/json'}
        if token:
            headers['X-OCR-Token'] = 'local-test-token'
        connection.request('POST', '/samples', body=json.dumps(payload), headers=headers)
        response = connection.getresponse()
        data = response.read()
        connection.close()
        return response.status, json.loads(data) if data else None

    def test_stores_image_and_index(self):
        status, payload = self.post({
            'id': 's-test-1', 'predicted': 'AB12', 'source': 'local', 'status': 'recognized',
            'nodeId': '900001', 'page': 'play', 'at': 1,
            'image': 'data:image/png;base64,' + base64.b64encode(self.image).decode(),
        })
        self.assertEqual(status, 200)
        self.assertTrue(payload['ok'])
        self.assertTrue((SAMPLE_DIR / 's-test-1.png').exists())
        lines = (SAMPLE_DIR / 'index.jsonl').read_text(encoding='utf-8').strip().splitlines()
        self.assertTrue(any(json.loads(line)['id'] == 's-test-1' for line in lines))

    def test_status_update_without_image(self):
        self.post({'id': 's-test-2', 'predicted': 'XY99', 'source': 'llm', 'status': 'recognized',
                   'image': 'data:image/png;base64,' + base64.b64encode(self.image).decode()})
        status, _ = self.post({'id': 's-test-2', 'predicted': 'XY99', 'source': 'llm',
                               'status': 'rejected', 'reason': 'need_code=1'})
        self.assertEqual(status, 200)
        lines = [json.loads(x) for x in (SAMPLE_DIR / 'index.jsonl').read_text(encoding='utf-8').strip().splitlines()]
        self.assertTrue(any(x['id'] == 's-test-2' and x['status'] == 'rejected' for x in lines))

    def test_rejects_bad_id_and_oversize(self):
        self.assertEqual(self.post({'id': '../escape', 'status': 'recognized'})[0], 400)
        self.assertEqual(self.post({'id': 'ok-id', 'image': 'not-base64!!'})[0], 400)
        self.assertEqual(self.post({'id': 'ok-id', 'status': 'recognized'}, token=False)[0], 401)

    def test_unknown_route_still_404(self):
        connection = http.client.HTTPConnection('127.0.0.1', self.port, timeout=5)
        connection.request('POST', '/nope', body=b'{}',
                           headers={'Content-Type': 'application/json', 'X-OCR-Token': 'local-test-token'})
        self.assertEqual(connection.getresponse().status, 404)
        connection.close()


if __name__ == '__main__':
    unittest.main()
