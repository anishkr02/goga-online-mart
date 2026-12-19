INSERT INTO settings (key,value,description) VALUES
 ('driver.emergency_monthly_cap','2','Verified pre-pickup exemptions per driver per period'),
 ('driver.emergency_reset_day','1','Day of month (1 to 28) at midnight Asia/Kolkata');

ALTER TABLE trips ADD COLUMN emergency_decision text
 CHECK (emergency_decision IN ('exempt','override','standard'));
CREATE INDEX trip_emergency_quota ON trips(driver_id,cancelled_at)
 WHERE emergency_decision='exempt';
