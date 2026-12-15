# This file must be included only by the public read/run locations.
# web-auth.inc is generated on the host, mode 0600, and never served.
include /etc/sandkasten/web-auth.inc;
proxy_set_header Cookie "";
proxy_set_header Host 127.0.0.1:18091;
proxy_set_header Connection "";
proxy_set_header X-Real-IP $remote_addr;
proxy_set_header X-Forwarded-For $remote_addr;
proxy_set_header X-Forwarded-Proto https;
proxy_set_header Origin $sk_public_origin;
proxy_http_version 1.1;
proxy_connect_timeout 3s;
proxy_read_timeout 84s;
proxy_send_timeout 12s;
proxy_buffering off;
proxy_cache off;
proxy_hide_header Access-Control-Allow-Origin;
proxy_hide_header Access-Control-Expose-Headers;
proxy_hide_header Access-Control-Allow-Headers;
proxy_hide_header Cache-Control;
proxy_hide_header Set-Cookie;
proxy_pass http://127.0.0.1:18091;
