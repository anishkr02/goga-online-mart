BEGIN;
CREATE TABLE account_preferences (
 user_id uuid PRIMARY KEY REFERENCES users ON DELETE CASCADE,
 display_name text CHECK(length(display_name) BETWEEN 1 AND 80),
 language text NOT NULL DEFAULT 'en' CHECK(language IN ('en','hi','as')),
 promotions boolean NOT NULL DEFAULT false,
 track_views boolean NOT NULL DEFAULT false,
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE saved_products (
 user_id uuid REFERENCES users ON DELETE CASCADE,
 product_id uuid REFERENCES products ON DELETE CASCADE,
 collection text NOT NULL CHECK(collection IN ('wishlist','later')),
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(user_id,product_id,collection)
);
CREATE TABLE favourite_shops (
 user_id uuid REFERENCES users ON DELETE CASCADE,
 shop_id uuid REFERENCES shops ON DELETE CASCADE,
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(user_id,shop_id)
);
CREATE TABLE recent_views (
 user_id uuid REFERENCES users ON DELETE CASCADE,
 product_id uuid REFERENCES products ON DELETE CASCADE,
 viewed_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(user_id,product_id)
);
CREATE TABLE support_requests (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 user_id uuid NOT NULL REFERENCES users,
 audience text NOT NULL CHECK(audience IN ('customer','driver')),
 topic text NOT NULL CHECK(topic IN ('order','payment','account','safety','other')),
 message text NOT NULL CHECK(length(message) BETWEEN 5 AND 1000),
 response text CHECK(length(response) BETWEEN 2 AND 1000),
 answered_by uuid REFERENCES users,
 answered_at timestamptz, created_at timestamptz NOT NULL DEFAULT now(),
 CHECK ((response IS NULL)=(answered_at IS NULL) AND (response IS NULL)=(answered_by IS NULL))
);
CREATE INDEX support_by_user ON support_requests(user_id,audience,created_at DESC);
CREATE INDEX support_pending ON support_requests(created_at) WHERE answered_at IS NULL;
ALTER TABLE account_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE saved_products ENABLE ROW LEVEL SECURITY;
ALTER TABLE favourite_shops ENABLE ROW LEVEL SECURITY;
ALTER TABLE recent_views ENABLE ROW LEVEL SECURITY;
ALTER TABLE support_requests ENABLE ROW LEVEL SECURITY;
COMMIT;
