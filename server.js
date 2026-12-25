/**
 * 本地零依赖启动入口：同时托管静态前端资源 (public/) 与高德空间博弈 API (/api/*)
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const { URL } = require('url');
const { handleApiRequest } = require('./lib/handler');

const PORT = Number(process.env.PORT || 3080);
const PUBLIC_DIR = path.join(__dirname, 'public');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon'
};

const server = http.createServer(async (req, res) => {
  const parsedUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);

  if (parsedUrl.pathname.startsWith('/api/')) {
    return handleApiRequest(req, res, parsedUrl);
  }

  let relPath = parsedUrl.pathname === '/' ? '/index.html' : parsedUrl.pathname;
  relPath = decodeURIComponent(relPath).replace(/\.\./g, '');
  const filePath = path.join(PUBLIC_DIR, relPath);

  if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
    fs.createReadStream(filePath).pipe(res);
  } else {
    const indexFallback = path.join(PUBLIC_DIR, 'index.html');
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    fs.createReadStream(indexFallback).pipe(res);
  }
});

server.listen(PORT, () => {
  console.log(`\n========================================================`);
  console.log(` 🚀 双人通勤最优解 · 空间博弈 AI 助手 已启动!`);
  console.log(` 🌐 本地访问地址: http://localhost:${PORT}`);
  console.log(` 🧭 高德 MCP Server + Web服务 API + 阿里云百炼 已就绪`);
  console.log(`========================================================\n`);
});
