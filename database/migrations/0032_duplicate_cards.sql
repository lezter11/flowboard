-- A duplicate resolution retains the card and all of its existing content.
ALTER TABLE cards
  ADD COLUMN duplicate_of_card_id TEXT,
  ADD CONSTRAINT uq_cards_board_id UNIQUE (board_id, id),
  ADD CONSTRAINT fk_cards_duplicate_same_board
    FOREIGN KEY (board_id, duplicate_of_card_id) REFERENCES cards (board_id, id),
  ADD CONSTRAINT ck_cards_duplicate_not_self CHECK (duplicate_of_card_id <> id);

CREATE INDEX idx_cards_duplicate_original ON cards (duplicate_of_card_id)
  WHERE duplicate_of_card_id IS NOT NULL;
