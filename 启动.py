# -*- coding: utf-8 -*-
"""一键启动入口。

双击 启动.bat（Windows）或 启动.command（Mac）即可，本文件负责：
1. 检查本机是否装了 Python（没装就给出明确提示）
2. 启动本地服务并自动打开浏览器
"""

import os
import sys

BASE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, BASE)


def check_python():
    if sys.version_info < (3, 7):
        print("需要 Python 3.7 或更高版本，当前是 %s" % sys.version.split()[0])
        print("请到 https://www.python.org/downloads/ 下载安装后重试。")
        input("按回车键关闭…")
        raise SystemExit(1)


def main():
    check_python()
    from kaoqing import server
    try:
        server.serve()
    except Exception as e:
        print("\n启动失败：%s" % e)
        input("按回车键关闭…")
        raise SystemExit(1)


if __name__ == "__main__":
    main()
