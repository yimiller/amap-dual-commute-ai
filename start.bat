@echo off
chcp 65001 >nul
title 双人通勤最优解 - 高德空间博弈 AI 助手
echo 正在启动 [双人通勤最优解] 本地服务 (http://localhost:3080) ...
start "" "http://localhost:3080"
node "%~dp0server.js"
pause
