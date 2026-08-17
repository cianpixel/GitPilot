@echo off
echo Dang dong Windows Explorer...
taskkill /f /im explorer.exe >nul 2>&1
timeout /t 1 /nobreak >nul

echo Dang xoa cache icon...
attrib -h -s "%localappdata%\IconCache.db" >nul 2>&1
del /f /q "%localappdata%\IconCache.db" >nul 2>&1

attrib -h -s "%localappdata%\Microsoft\Windows\Explorer\iconcache*.db" >nul 2>&1
del /f /q "%localappdata%\Microsoft\Windows\Explorer\iconcache*.db" >nul 2>&1

attrib -h -s "%localappdata%\Microsoft\Windows\Explorer\thumbcache*.db" >nul 2>&1
del /f /q "%localappdata%\Microsoft\Windows\Explorer\thumbcache*.db" >nul 2>&1

echo Dang khoi dong lai Windows Explorer...
start explorer.exe
echo Hoan tat xoa cache icon!
