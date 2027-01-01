-- Existing clients remain compatible until their first authenticated proof.
ALTER TABLE devices ADD COLUMN ws_proof_required INTEGER NOT NULL DEFAULT 0 CHECK(ws_proof_required IN (0,1));
