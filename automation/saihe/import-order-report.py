"""Match the selected Saihe order report to the local review site."""
import argparse
import csv
import io
import json
import re
from pathlib import Path
import sys
from urllib.request import Request, urlopen
from urllib.error import HTTPError

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "data" / "python-packages"))
import xlrd

parser = argparse.ArgumentParser()
parser.add_argument("report", type=Path)
parser.add_argument("--base-url", default="http://127.0.0.1:3210")
parser.add_argument("--inspect", action="store_true")
parser.add_argument("--json", action="store_true")
parser.add_argument("--targets-stdin", action="store_true")
args = parser.parse_args()
book = xlrd.open_workbook(args.report)
sheet = book.sheet_by_index(0)
headers = [str(sheet.cell_value(0, col)).strip() for col in range(sheet.ncols)]
sku_header = next((h for h in headers if h.replace(" ", "") == "发货产品SKU"), None)
if not sku_header or "订单备注" not in headers:
    raise ValueError("报告缺少发货产品SKU或订单备注，实际表头 " + repr(headers))
if args.inspect:
    print(json.dumps({"rows": sheet.nrows - 1, "headers": headers}, ensure_ascii=False))
    sys.exit(0)
output = io.StringIO()
writer = csv.writer(output, delimiter="\t", lineterminator="\r\n")
writer.writerow(["发货产品SKU", "订单备注"])
if args.targets_stdin:
    targets = set(json.load(sys.stdin))
    if any(not isinstance(sku, str) or not sku.isdigit() for sku in targets):
        raise ValueError("目标系统SKU无效")
else:
    with urlopen(args.base_url + "/api/state", timeout=10) as response:
        batch = json.load(response)["batches"][0]["id"]
    with urlopen(args.base_url + "/api/items?batch=" + str(batch), timeout=10) as response:
        targets = {item["sku"] for item in json.load(response) if item["name"] and item["decision"] in ["keep", "pending"]}
rows = []
for row in range(1, sheet.nrows):
    sku = sheet.cell_value(row, headers.index(sku_header))
    if isinstance(sku, float) and sku.is_integer():
        sku = str(int(sku))
    note = sheet.cell_value(row, headers.index("订单备注"))
    if not str(sku).strip() and not str(note).strip():
        continue
    parts = list(dict.fromkeys(re.split(r"[,，]\s*", str(sku).strip())))
    if any(not part.isdigit() for part in parts):
        raise ValueError(f"第{row+1}行发货产品SKU格式无法识别")
    for part in parts:
        if part in targets:
            writer.writerow([part, str(note)])
            rows.append({"发货产品SKU": part, "订单备注": str(note)})
if args.json:
    print(json.dumps({"rows": rows, "meta": {"reportRows": sheet.nrows - 1, "matchedRows": len(rows)}}, ensure_ascii=False))
    sys.exit(0)
payload = json.dumps({"actor": "本机执行程序", "text": output.getvalue()}, ensure_ascii=False).encode("utf-8")
request = Request(args.base_url + "/api/orders", data=payload, headers={"Content-Type": "application/json"})
try:
    with urlopen(request, timeout=30) as response:
        print(response.read().decode("utf-8"))
except HTTPError as error:
    print(error.read().decode("utf-8"))
    sys.exit(1)
