-- 026 Menu position: each client picks the main menu across the top (default) or down the left side.
INSERT INTO setting (key, value, grp, description)
SELECT 'ui.menu_layout', '"top"', 'Appearance', 'Main menu position: top or left'
WHERE NOT EXISTS (SELECT 1 FROM setting WHERE key = 'ui.menu_layout');
