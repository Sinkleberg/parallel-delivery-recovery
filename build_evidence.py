"""Package the two verified runs without copying private databases or traces."""
from pathlib import Path
import argparse
import json

from verify import verify_receipt


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("pilot",type=Path)
    parser.add_argument("full",type=Path)
    parser.add_argument("output",type=Path)
    args=parser.parse_args()
    result={phase:json.loads(getattr(args,phase).read_text(encoding="utf8")) for phase in ("pilot","full")}
    for receipt in result.values():
        verify_receipt(receipt)
    args.output.mkdir(exist_ok=True)
    data=json.dumps(result,indent=2)+"\n"
    (args.output/"result.json").write_text(data,encoding="utf8")
    (args.output/"data.js").write_text("window.PARALLEL_DELIVERY = "+data.rstrip()+";\n",encoding="utf8")


if __name__=="__main__":
    main()
