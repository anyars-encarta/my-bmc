CREATE TABLE IF NOT EXISTS "investigation" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"g_drg" varchar(30) NOT NULL,
	"name" varchar(200) NOT NULL,
	"covered" boolean DEFAULT false NOT NULL,
	"nhis_tariff" numeric(12,2),
	"topup" numeric(12,2),
	"self_tariff" numeric(12,2),
	"active" boolean DEFAULT true NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "investigation_g_drg_uq" ON "investigation" (lower("g_drg"));
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "procedure_catalog" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"g_drg" varchar(30) NOT NULL,
	"name" varchar(200) NOT NULL,
	"covered" boolean DEFAULT false NOT NULL,
	"nhis_tariff" numeric(12,2),
	"topup" numeric(12,2),
	"self_tariff" numeric(12,2),
	"active" boolean DEFAULT true NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "procedure_catalog_g_drg_uq" ON "procedure_catalog" (lower("g_drg"));
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "medicine" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code" varchar(30) NOT NULL,
	"name" varchar(200) NOT NULL,
	"brand" varchar(200),
	"covered" boolean DEFAULT false NOT NULL,
	"nhis_tariff" numeric(12,2),
	"topup" numeric(12,2),
	"self_tariff" numeric(12,2),
	"active" boolean DEFAULT true NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "medicine_code_uq" ON "medicine" (lower("code"));
--> statement-breakpoint
INSERT INTO "medicine" ("id", "code", "name", "brand", "covered", "active")
SELECT d.id,
       'LEG-' || replace(replace(trim(trailing '=' FROM encode(uuid_send(d.id), 'base64')), '/', '_'), '+', '-'),
       d.generic_name,
       d.brand_name,
       d.nhis_listed,
       d.active
FROM "drug" d
ON CONFLICT DO NOTHING;
