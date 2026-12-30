ALTER TABLE appointment
ADD COLUMN IF NOT EXISTS service_item_id uuid REFERENCES service_item(id);
