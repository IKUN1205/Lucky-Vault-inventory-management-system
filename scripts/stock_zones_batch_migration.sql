-- Will 12/03 + 12/09 (Gary's permissions, D-20261203-14): a Grading batch taken into stock is a zone named as the batch until its cards are moved
-- to real zones. Against the live database, once. Only stock_zone_qty: every name let in before is still let in, no row is touched.
-- stock_check_scans keeps its check (a batch is never counted). BATCH_ZONE_PATTERN / BATCH_ZONE_LENGTH in src/lib/stockCheck.js.
-- 12/09 again: more than one slash is allowed (a batch was named 12/5-12/9 buys).
BEGIN;

ALTER TABLE stock_zone_qty DROP CONSTRAINT stock_zone_qty_zone_check;
ALTER TABLE stock_zone_qty ADD CONSTRAINT stock_zone_qty_zone_check CHECK (zone ~ '^([A-J][1-5]|DB[1-5]|(BLU|PUR|RED|GRN|YEL|BLK|LD|JPOP)[1-5]|Unsorted|Store)$'
  OR (length(zone) <= 40 AND zone ~ '^[A-Za-z0-9 ./_-]*[0-9]{1,2}/[0-9]{1,2}[A-Za-z0-9 ./_-]*$'));

COMMIT;
