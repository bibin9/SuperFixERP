-- 050 UAT, 2 Dec: five more master lists, picked from searchable dropdowns with "+ Add new" instead of typed by hand:
-- vehicle makes and models, vehicle colours, insurance companies, technician skills and payment terms. Additive only;
-- the vehicle keeps make, model and colour as text (the name picked), so old records and reports are unchanged.
CREATE TABLE IF NOT EXISTS vehicle_make (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  sort int NOT NULL DEFAULT 100,
  active boolean NOT NULL DEFAULT true
);
CREATE UNIQUE INDEX IF NOT EXISTS vehicle_make_name_uq ON vehicle_make (lower(name));

CREATE TABLE IF NOT EXISTS vehicle_model (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  make_id uuid NOT NULL REFERENCES vehicle_make(id),
  name text NOT NULL,
  active boolean NOT NULL DEFAULT true
);
CREATE UNIQUE INDEX IF NOT EXISTS vehicle_model_name_uq ON vehicle_model (make_id, lower(name));

CREATE TABLE IF NOT EXISTS vehicle_colour (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  name_ar text,
  sort int NOT NULL DEFAULT 100,
  active boolean NOT NULL DEFAULT true
);
CREATE UNIQUE INDEX IF NOT EXISTS vehicle_colour_name_uq ON vehicle_colour (lower(name));

CREATE TABLE IF NOT EXISTS insurance_company (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  phone text,
  email text,
  active boolean NOT NULL DEFAULT true
);
CREATE UNIQUE INDEX IF NOT EXISTS insurance_company_name_uq ON insurance_company (lower(name));
ALTER TABLE vehicle ADD COLUMN IF NOT EXISTS insurance_company text;

CREATE TABLE IF NOT EXISTS skill (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  active boolean NOT NULL DEFAULT true
);
CREATE UNIQUE INDEX IF NOT EXISTS skill_name_uq ON skill (lower(name));
CREATE TABLE IF NOT EXISTS technician_skill (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES app_user(id),
  skill_id uuid NOT NULL REFERENCES skill(id),
  active boolean NOT NULL DEFAULT true,
  UNIQUE (user_id, skill_id)
);

CREATE TABLE IF NOT EXISTS payment_term (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  days int NOT NULL CHECK (days >= 0 AND days <= 365),
  active boolean NOT NULL DEFAULT true,
  UNIQUE (days)
);

-- Starting values: what is already on the cars, plus the usual ones.
INSERT INTO vehicle_make (name) VALUES ('Toyota'),('Nissan'),('Lexus'),('Mitsubishi'),('Honda'),('Hyundai'),('Kia'),('Ford'),('Chevrolet'),('GMC'),
  ('Mercedes-Benz'),('BMW'),('Audi'),('Volkswagen'),('Land Rover'),('Jeep'),('Dodge'),('Mazda'),('Infiniti'),('Porsche')
ON CONFLICT DO NOTHING;
INSERT INTO vehicle_make (name)
SELECT DISTINCT ON (lower(trim(make))) trim(make) FROM vehicle WHERE trim(coalesce(make, '')) <> ''
ON CONFLICT DO NOTHING;
INSERT INTO vehicle_model (make_id, name)
SELECT DISTINCT ON (mk.id, lower(trim(v.model))) mk.id, trim(v.model)
FROM vehicle v JOIN vehicle_make mk ON lower(mk.name) = lower(trim(v.make))
WHERE trim(coalesce(v.model, '')) <> ''
ON CONFLICT DO NOTHING;
INSERT INTO vehicle_colour (name, sort) VALUES ('White',1),('Black',2),('Silver',3),('Grey',4),('Red',5),('Blue',6),('Brown',7),('Beige',8),('Gold',9),('Green',10)
ON CONFLICT DO NOTHING;
INSERT INTO vehicle_colour (name)
SELECT DISTINCT ON (lower(trim(colour))) trim(colour) FROM vehicle WHERE trim(coalesce(colour, '')) <> ''
ON CONFLICT DO NOTHING;
INSERT INTO skill (name) VALUES ('Mechanical'),('Electrical'),('A/C'),('Body and paint'),('Tyres and alignment'),('Diagnostics')
ON CONFLICT DO NOTHING;
INSERT INTO payment_term (name, days) VALUES ('Cash',0),('7 days',7),('15 days',15),('30 days',30),('45 days',45),('60 days',60),('90 days',90)
ON CONFLICT DO NOTHING;
INSERT INTO payment_term (name, days)
SELECT DISTINCT payment_terms_days || ' days', payment_terms_days FROM customer WHERE payment_terms_days IS NOT NULL
UNION SELECT DISTINCT payment_terms_days || ' days', payment_terms_days FROM supplier WHERE payment_terms_days IS NOT NULL
ON CONFLICT DO NOTHING;
INSERT INTO vehicle_model (make_id, name)
SELECT mk.id, x.model FROM (VALUES ('Toyota','Land Cruiser'),('Toyota','Prado'),('Toyota','Camry'),('Toyota','Corolla'),('Toyota','Hilux'),('Toyota','Yaris'),
  ('Nissan','Patrol'),('Nissan','Sunny'),('Nissan','Altima'),('Lexus','LX570'),('Mitsubishi','Pajero'),('Honda','Accord'),('Hyundai','Tucson'),('Kia','Sorento'),
  ('Ford','Explorer'),('Chevrolet','Tahoe'),('GMC','Yukon'),('Land Rover','Range Rover'),('Jeep','Wrangler'),('Mercedes-Benz','G-Class')) x(make, model)
JOIN vehicle_make mk ON lower(mk.name) = lower(x.make)
ON CONFLICT DO NOTHING;
INSERT INTO insurance_company (name) VALUES ('ADNIC'),('Sukoon (Oman Insurance)'),('Orient Insurance'),('GIG Gulf'),('RSA'),('Tokio Marine'),
  ('Al Wathba Insurance'),('Dubai Insurance'),('Watania Takaful'),('Salama')
ON CONFLICT DO NOTHING;
-- Service bundles: a line may carry its own price (empty = the service's labour rate or the part's list price).
ALTER TABLE service_bundle_line ADD COLUMN IF NOT EXISTS unit_price numeric(14,2) CHECK (unit_price IS NULL OR unit_price >= 0);
