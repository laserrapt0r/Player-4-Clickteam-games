#!/usr/bin/env python3
"""Tiny static server for the player (ES modules need http://, not file://)."""
import http.server
import socketserver
import sys

PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8321

class Handler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {
        **http.server.SimpleHTTPRequestHandler.extensions_map,
        '.js': 'text/javascript',
        '.mjs': 'text/javascript',
    }

    def end_headers(self):
        self.send_header('Cache-Control', 'no-store')
        super().end_headers()

with socketserver.TCPServer(('127.0.0.1', PORT), Handler) as httpd:
    print(f'Player läuft auf http://127.0.0.1:{PORT}/')
    httpd.serve_forever()
