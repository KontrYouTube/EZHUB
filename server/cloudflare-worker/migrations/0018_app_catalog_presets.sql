-- Expanded known preset list, preserving existing selections/deny rules and invalidating old ETags.
UPDATE club_settings SET catalog_version=lower(hex(randomblob(4)))||'-'||lower(hex(randomblob(2)))||'-4'||substr(lower(hex(randomblob(2))),2)||'-8'||substr(lower(hex(randomblob(2))),2)||'-'||lower(hex(randomblob(6))) WHERE id=1;
