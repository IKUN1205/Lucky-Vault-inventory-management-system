-- Will 2026-12-18 20:43 (LV page)「再给我两个」: two more Pokemon zone rows in Master after K / L: M and N (M1-M5, N1-N5). Only the letter range changes ([A-L] -> [A-N]).
ALTER TABLE stock_check_scans DROP CONSTRAINT IF EXISTS stock_check_scans_zone_check;
ALTER TABLE stock_check_scans ADD CONSTRAINT stock_check_scans_zone_check CHECK (zone ~ '^([A-N][1-5]|DB[1-5]|(BLU|PUR|RED|GRN|YEL|BLK|LD|JPOP)[1-5]|SC[1-4]|Unsorted|Store)$');
ALTER TABLE stock_zone_qty DROP CONSTRAINT IF EXISTS stock_zone_qty_zone_check;
ALTER TABLE stock_zone_qty ADD CONSTRAINT stock_zone_qty_zone_check CHECK (zone ~ '^([A-N][1-5]|DB[1-5]|(BLU|PUR|RED|GRN|YEL|BLK|LD|JPOP)[1-5]|SC[1-4]|Unsorted|Store)$' OR (length(zone) <= 40 AND zone ~ '^[A-Za-z0-9 ./_-]*[0-9]{1,2}/[0-9]{1,2}[A-Za-z0-9 ./_-]*$'));
