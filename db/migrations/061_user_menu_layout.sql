-- 061 Each person can choose the menu at the top or on the left for themselves (4 Dec).
-- Empty means they follow the company default set on the Look page (top unless changed).
ALTER TABLE app_user ADD COLUMN menu_layout text CHECK (menu_layout IS NULL OR menu_layout IN ('top', 'left'));
