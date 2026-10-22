#!/usr/bin/env python3
"""
本地验证码 OCR 准确率评估（可复现）

用 tools/captcha-samples/ 里的 60 张真实验证码（从站点的 /service/code
和 /service/code/aa 下载并人工标注），对比 ddddocr 在不同预处理下的 4 位全对率。

用法:
    pip install ddddocr pillow opencv-python
    python3 tools/eval-ocr.py

注意:
- 标签是我自己逐张看图标的，可能有 1~2 张标错；如果你发现某张「明明识别对了却算错」，
  大概率是标签的问题，改 labels.json 即可。
- 脚本面板里「本地优先」模式发给服务端的是 **2 倍最近邻放大** 后的图，
  所以看「upscale x2 NEAREST」那一行才是线上真实水平。
"""

import glob
import io
import json
import os
import sys
from collections import Counter

try:
    import ddddocr
    from PIL import Image
except ImportError:
    sys.exit('缺少依赖，请先执行：pip install ddddocr pillow')

HERE = os.path.dirname(os.path.abspath(__file__))
SAMPLES = os.path.join(HERE, 'captcha-samples')
LABELS = json.load(open(os.path.join(SAMPLES, 'labels.json'), encoding='utf-8'))

OCR = ddddocr.DdddOcr(show_ad=False)
OCR_BETA = ddddocr.DdddOcr(show_ad=False, beta=True)


def enc(im):
    b = io.BytesIO()
    im.save(b, 'PNG')
    return b.getvalue()


def to_img(raw):
    return Image.open(io.BytesIO(raw)).convert('RGB')


def pre_raw(raw):
    return raw


def pre_up(scale, resample):
    def f(raw):
        im = to_img(raw)
        w, h = im.size
        return enc(im.resize((w * scale, h * scale), resample))
    return f


def pre_open(raw):
    import cv2
    import numpy as np
    a = cv2.cvtColor(np.array(to_img(raw)), cv2.COLOR_RGB2BGR)
    ker = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3))
    a = cv2.morphologyEx(a, cv2.MORPH_OPEN, ker)
    return enc(Image.fromarray(cv2.cvtColor(a, cv2.COLOR_BGR2RGB)))


def evaluate(name, prep, ocr, files, collect=None, post=None):
    ok = 0
    per_char_ok = per_char_tot = 0
    conf = Counter()
    bad = []
    for f in files:
        key = os.path.basename(f)[:-4]
        truth = LABELS[key]
        raw = open(f, 'rb').read()
        try:
            pred = ocr.classification(prep(raw)).upper().strip()
            if post:
                pred = post(pred)
        except Exception as e:
            pred = 'ERR:' + str(e)[:20]
        if pred == truth:
            ok += 1
        else:
            bad.append((key, truth, pred))
        # 逐字符（只在长度一致时统计，否则算全错）
        if len(pred) == len(truth):
            for a, b in zip(pred, truth):
                per_char_tot += 1
                if a == b:
                    per_char_ok += 1
                else:
                    conf[(b, a)] += 1
        else:
            per_char_tot += len(truth)
        if collect is not None:
            collect[key] = pred
    pct = ok / len(files) * 100
    cpc = (per_char_ok / per_char_tot * 100) if per_char_tot else 0
    print(f'{name:32} 整图 {ok:2}/{len(files)} = {pct:5.1f}%   逐字符 {cpc:5.1f}%')
    return ok, bad, conf


def main():
    files = sorted(f for f in glob.glob(os.path.join(SAMPLES, '*.png'))
                   if os.path.basename(f)[:-4] in LABELS)
    print(f'样本: {len(files)} 张（{SAMPLES}）\n')

    print('=' * 74)
    print('各预处理方案对比')
    print('=' * 74)
    evaluate('原始 90x40', pre_raw, OCR, files)
    evaluate('upscale x2 NEAREST  <- 线上用的', pre_up(2, Image.NEAREST), OCR, files)
    evaluate('upscale x3 NEAREST', pre_up(3, Image.NEAREST), OCR, files)
    evaluate('upscale x2 LANCZOS', pre_up(2, Image.LANCZOS), OCR, files)
    try:
        evaluate('upscale x2 NEAREST + beta', pre_up(2, Image.NEAREST), OCR_BETA, files)
    except Exception as e:
        print('  (beta 模型不可用:', e, ')')
    try:
        evaluate('开运算去噪 3x3', pre_open, OCR, files)
    except ImportError:
        print('  (跳过开运算：没装 opencv-python)')

    print()
    print('=' * 74)
    print('线上方案（upscale x2 NEAREST）详细结果')
    print('=' * 74)
    preds = {}
    ok, bad, conf = evaluate('upscale x2 NEAREST', pre_up(2, Image.NEAREST), OCR, files, preds)

    print(f'\n错例（{len(bad)} 张）:')
    for k, t, p in bad:
        print(f'   {k}  标注={t}  识别={p}')

    print('\n逐字符混淆（标注 -> 识别，出现次数）:')
    for (t, p), n in conf.most_common(12):
        print(f'   {t} -> {p}   x{n}')

    n = len(files)
    print()
    print('=' * 74)
    print('线上完整流程（2x 最近邻放大 + 字符集修正 0/O->Q + 剔除非字母数字）')
    print('=' * 74)

    def prod(s):
        s = ''.join(c for c in s.upper() if c.isdigit() or ('A' <= c <= 'Z'))
        return s.replace('0', 'Q').replace('O', 'Q')

    okp, badp, confp = evaluate('生产配置（脚本实际用的）', pre_up(2, Image.NEAREST), OCR, files, post=prod)
    print(f'\n错例（{len(badp)} 张）:')
    for k, t, p2 in badp:
        print(f'   {k}  标注={t}  识别={p2}')

    print()
    print('=' * 74)
    print('配合重试后的期望成功率（每次识别相互独立）')
    print('=' * 74)
    for k in (1, 2, 3, 4):
        print(f'   最多试 {k} 次: {(1 - (1 - okp / n) ** k) * 100:.2f}%')

    print()
    print('说明: 播放中的 need_code=1 错了会拿到新图、可无限重试；')
    print('      登录页最多自动提交 5 次（防锁号），但识别失败不计入这 5 次。')


if __name__ == '__main__':
    main()
