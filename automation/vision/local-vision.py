import argparse
import json
from pathlib import Path
import re
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "data" / "python-packages"))
parser = argparse.ArgumentParser()
parser.add_argument("mode", choices=["captcha", "text"])
parser.add_argument("image", type=Path)
args = parser.parse_args()
if args.mode == "captcha":
    import ddddocr
    engine = ddddocr.DdddOcr(show_ad=False)
    result = engine.classification(args.image.read_bytes())
    if not re.fullmatch(r"\d{4}", result):
        raise ValueError("验证码识别结果不是四位数字")
    print(json.dumps({"code": result}))
else:
    from rapidocr_onnxruntime import RapidOCR
    result, _ = RapidOCR()(str(args.image))
    print(json.dumps({"lines": [
        {"box": item[0], "text": item[1], "confidence": item[2]}
        for item in (result or [])
    ]}, ensure_ascii=False))
