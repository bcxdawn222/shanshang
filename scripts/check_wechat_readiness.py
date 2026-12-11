"""只读核对微信商户材料和服务器配置，仅记录检查结果。"""
import argparse
from datetime import datetime, timezone
import ipaddress
import logging
from pathlib import Path
import re
import subprocess
import zipfile

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding, rsa
from cryptography.x509.oid import NameOID

ROOT = Path(__file__).resolve().parents[1]

REMOTE_CHECK = """
import pathlib, shlex, subprocess
from typing import Dict
names = (
    'WECHAT_PAY_ENABLED', 'WECHAT_APP_ID', 'WECHAT_MCH_ID',
    'WECHAT_CERT_SERIAL', 'WECHAT_PRIVATE_KEY_PATH', 'WECHAT_PUBLIC_KEY_ID',
    'WECHAT_PUBLIC_KEY_PATH', 'WECHAT_API_V3_KEY', 'WECHAT_NOTIFY_URL',
)
configured: Dict[str, str] = {}
for line in pathlib.Path('/etc/shanshang/server.env').read_text().splitlines():
    if not line.strip() or line.lstrip().startswith('#'):
        continue
    key, separator, raw = line.partition('=')
    if separator and key.strip() in names:
        parts = shlex.split(raw, comments=True)
        configured[key.strip()] = ' '.join(parts)
pid = subprocess.check_output(
    ['systemctl', 'show', 'shanshang', '-p', 'MainPID', '--value'], universal_newlines=True
).strip()
if not pid.isdigit() or pid == '0':
    raise RuntimeError('服务未运行，无法核对生效配置')
running: Dict[str, str] = {}
for item in pathlib.Path('/proc/' + pid + '/environ').read_bytes().split(b'\\0'):
    key, separator, value = item.partition(b'=')
    if separator and key.decode() in names:
        running[key.decode()] = value.decode()
for label, values in [('配置文件', configured), ('运行进程', running)]:
    for name in names:
        value = values.get(name, '')
        result = '已填写' if value else '缺失'
        if name == 'WECHAT_PAY_ENABLED':
            result = '已启用' if value == '1' else '未启用'
        print(label + ' ' + name + ' ' + result)
"""


def check_local(bundle: Path, public_key_path: Path, merchant_id: str) -> None:
    with zipfile.ZipFile(bundle) as archive:
        certificate = x509.load_pem_x509_certificate(archive.read("apiclient_cert.pem"))
        private_key = serialization.load_pem_private_key(
            archive.read("apiclient_key.pem"), password=None
        )
    public_key = serialization.load_pem_public_key(public_key_path.read_bytes())
    certificate_key = certificate.public_key()
    if not isinstance(private_key, rsa.RSAPrivateKey):
        raise ValueError("商户私钥不是RSA密钥")
    if not isinstance(certificate_key, rsa.RSAPublicKey):
        raise ValueError("商户证书不包含RSA公钥")
    if not isinstance(public_key, rsa.RSAPublicKey):
        raise ValueError("微信支付公钥不是RSA密钥")
    if min(private_key.key_size, certificate_key.key_size, public_key.key_size) < 2048:
        raise ValueError("RSA密钥长度不足2048位")
    if private_key.public_key().public_numbers() != certificate_key.public_numbers():
        raise ValueError("商户证书与私钥不匹配")
    merchant_names = certificate.subject.get_attributes_for_oid(NameOID.COMMON_NAME)
    if len(merchant_names) != 1 or merchant_names[0].value != merchant_id:
        raise ValueError("商户证书归属不匹配")
    now = datetime.now(timezone.utc)
    starts_at = certificate.not_valid_before_utc
    ends_at = certificate.not_valid_after_utc
    if not starts_at <= now <= ends_at:
        raise ValueError("商户证书不在有效期内")
    if public_key.public_numbers() == certificate_key.public_numbers():
        raise ValueError("微信支付公钥与商户公钥相同，请核对文件")
    message = b"shanshang-wechat-local-readiness-check"
    signature = private_key.sign(message, padding.PKCS1v15(), hashes.SHA256())
    certificate_key.verify(signature, message, padding.PKCS1v15(), hashes.SHA256())
    logging.info("商户号归属、证书私钥匹配和本地签名验签通过")
    logging.info("商户证书序列号 %X", certificate.serial_number)
    logging.info("商户证书有效期UTC %s 至 %s", starts_at.isoformat(), ends_at.isoformat())
    logging.info("微信支付公钥格式通过，RSA位数 %s", public_key.key_size)
    logging.info("微信支付公钥与用户提供公钥ID的对应关系仍需商户平台核对")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--bundle", required=True, type=Path)
    parser.add_argument("--public-key", required=True, type=Path)
    parser.add_argument("--merchant-id", required=True)
    parser.add_argument("--host")
    parser.add_argument("--bind-address", type=ipaddress.ip_address)
    args = parser.parse_args()
    if not re.fullmatch(r"\d{6,20}", args.merchant_id):
        parser.error("商户号格式不正确")
    if args.host and not re.fullmatch(r"[a-zA-Z0-9_.@-]+", args.host):
        parser.error("SSH目标格式不正确")
    logs = ROOT / "logs"
    logs.mkdir(exist_ok=True)
    log_path = logs / f"wechat-readiness-{datetime.now():%Y%m%d-%H%M%S}.log"
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s %(message)s",
        handlers=[logging.FileHandler(log_path, encoding="utf-8"), logging.StreamHandler()],
    )
    logging.info("日志 %s", log_path)
    check_local(args.bundle, args.public_key, args.merchant_id)
    if args.host:
        command = ["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=15"]
        if args.bind_address:
            command.extend(["-o", f"BindAddress={args.bind_address}"])
        command.extend([args.host, "python3 -"])
        result = subprocess.run(
            command, input=REMOTE_CHECK, capture_output=True, text=True,
            encoding="utf-8", timeout=40,
        )
        if result.returncode:
            logging.error("远程只读检查失败，SSH退出码 %s", result.returncode)
            for line in result.stderr.splitlines():
                logging.error("%s", line)
            return result.returncode
        for line in result.stdout.splitlines():
            logging.info("%s", line)
    logging.info("检查完成；平台密钥保存、AppID绑定及真实支付仍需分别验收")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
