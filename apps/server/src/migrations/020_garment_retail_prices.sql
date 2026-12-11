ALTER TABLE garment ADD COLUMN suit_price_fen INTEGER CHECK (suit_price_fen IS NULL OR (suit_price_fen >= 0 AND suit_price_fen <= 99999999));
ALTER TABLE garment ADD COLUMN top_price_fen INTEGER CHECK (top_price_fen IS NULL OR (top_price_fen >= 0 AND top_price_fen <= 99999999));
ALTER TABLE garment ADD COLUMN bottom_price_fen INTEGER CHECK (bottom_price_fen IS NULL OR (bottom_price_fen >= 0 AND bottom_price_fen <= 99999999));
