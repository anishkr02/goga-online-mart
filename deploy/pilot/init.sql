-- Only during first initialization of the dedicated pilot database.
\set ON_ERROR_STOP on
\getenv app_password PILOT_DB_PASSWORD
CREATE ROLE nijomart LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD :'app_password';
ALTER DATABASE nijomart_pilot OWNER TO nijomart;
