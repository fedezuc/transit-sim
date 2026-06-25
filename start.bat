@echo off
REM Launch the merged app on Windows: backend (DuckDB) + frontend (Vite).
setlocal
set "HERE=%~dp0"
if "%DATA_ROOT%"=="" set "DATA_ROOT=%HERE%..\transit_prediction_dataset_2026-06-22\db_parquet"
echo DATA_ROOT = %DATA_ROOT%
start "DB backend"  cmd /k "cd /d %HERE%backend && npm install && npm start"
start "DB frontend" cmd /k "cd /d %HERE%frontend && npm install && npm run dev"
echo Backend on http://localhost:8000  -  Frontend on http://localhost:5173
endlocal
