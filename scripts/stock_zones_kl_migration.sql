-- Will 2026-12-18 (LV page): two more Pokemon zone rows in Master, K and L (K1-K5, L1-L5). Only the letter range changes ([A-J] -> [A-L]).
ALTER TABLE stock_check_scans DROP CONSTRAINT IF EXISTS stock_check_scans_zone_check;
ALTER TABLE stock_check_scans ADD CONSTRAINT stock_check_scans_zone_check CHECK (zone ~ '^([A-L][1-5]|DB[1-5]|(BLU|PUR|RED|GRN|YEL|BLK|LD|JPOP)[1-5]|SC[1-4]|Unsorted|Store)$');
ALTER TABLE stock_zone_qty DROP CONSTRAINT IF EXISTS stock_zone_qty_zone_check;
ALTER TABLE stock_zone_qty ADD CONSTRAINT stock_zone_qty_zone_check CHECK (zone ~ '^([A-L][1-5]|DB[1-5]|(BLU|PUR|RED|GRN|YEL|BLK|LD|JPOP)[1-5]|SC[1-4]|Unsorted|Store)$' OR (length(zone) <= 40 AND zone ~ '^[A-Za-z0-9 ./_-]*[0-9]{1,2}/[0-9]{1,2}[A-Za-z0-9 ./_-]*$'));
