-- 2026-12-15, Will 12/15 (D-20261215-05, Will has the owner's permissions): Front Store singles are kept in 4 showcases, SC1-SC4.
-- NOT RUN YET. Must be run against the live database BEFORE the app change that writes SC1-SC4 deploys, and only while no stock
-- check round is open. Only the two zone-name checks change: SC[1-4] is added to the first alternative, every name let in before is
-- still let in (the batch alternative of stock_zone_qty is unchanged), no row is touched. Safe to run twice: each check is dropped
-- if it exists and added again. The pattern is ZONE_PATTERN in src/lib/stockCheck.js (scratchpad/stock_zones_test.mjs holds them equal).
BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE stock_check_scans DROP CONSTRAINT IF EXISTS stock_check_scans_zone_check;
ALTER TABLE stock_check_scans ADD CONSTRAINT stock_check_scans_zone_check CHECK (zone ~ '^([A-J][1-5]|DB[1-5]|(BLU|PUR|RED|GRN|YEL|BLK|LD|JPOP)[1-5]|SC[1-4]|Unsorted|Store)$');

ALTER TABLE stock_zone_qty DROP CONSTRAINT IF EXISTS stock_zone_qty_zone_check;
ALTER TABLE stock_zone_qty ADD CONSTRAINT stock_zone_qty_zone_check CHECK (zone ~ '^([A-J][1-5]|DB[1-5]|(BLU|PUR|RED|GRN|YEL|BLK|LD|JPOP)[1-5]|SC[1-4]|Unsorted|Store)$'
  OR (length(zone) <= 40 AND zone ~ '^[A-Za-z0-9 ./_-]*[0-9]{1,2}/[0-9]{1,2}[A-Za-z0-9 ./_-]*$'));

COMMIT;
