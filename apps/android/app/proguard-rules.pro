# Preserve Android component entry points under R8.
-keep class top.ntylxxgc.shanshang.kiosk.kiosk.KioskDeviceAdminReceiver { *; }
-keep class top.ntylxxgc.shanshang.kiosk.kiosk.BootReceiver { *; }
-keep class top.ntylxxgc.shanshang.kiosk.ota.PackageReplacedReceiver { *; }
-keep class top.ntylxxgc.shanshang.kiosk.ota.OtaInstallReceiver { *; }
