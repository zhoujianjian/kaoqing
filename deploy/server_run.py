# -*- coding: utf-8 -*-
"""服务器部署入口（systemd 调用）。

通过环境变量配置：
  KAOQING_HOST  监听地址，默认 127.0.0.1（只让本机 nginx 转发，不直接暴露端口）
  KAOQING_PORT  监听端口，默认 18765
  KAOQING_AUTH  访问口令 "用户名:密码"，设置后打开页面会先进入登录页（Cookie 会话，微信内也能正常输入）；
                不设则不校验，本地直接用无需登录
"""

import os
import sys

BASE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, BASE)

from kaoqing import server  # noqa: E402

if __name__ == "__main__":
    server.serve(
        port=int(os.environ.get("KAOQING_PORT", "18765")),
        open_browser=False,
        host=os.environ.get("KAOQING_HOST", "127.0.0.1"),
    )
