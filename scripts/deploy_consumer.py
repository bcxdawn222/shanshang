"""发布消费者功能，复用已有备份、迁移预演与后端优先发布流程。"""
from pathlib import Path
import subprocess
import sys

if __name__ == "__main__":
    raise SystemExit(subprocess.call([sys.executable, str(Path(__file__).with_name("deploy_subscription.py")),
                                    *sys.argv[1:], "--feature", "consumer"]))
