-- 059 Menu position and PROfix name: the main menu goes across the top by default (each client can switch
-- back to the left menu on the Look page), and the product name shown in the menu becomes PROfix
-- unless the company already typed its own name.
INSERT INTO setting (key, value, grp, description)
SELECT 'style.menu_layout', '"top"', 'Style', 'Main menu position: top (default) or left'
WHERE NOT EXISTS (SELECT 1 FROM setting WHERE key = 'style.menu_layout' AND branch_id IS NULL);
UPDATE setting SET value = '"PROfix"', updated_at = now() WHERE key = 'style.app_name' AND branch_id IS NULL AND value = '"AUTOVIQO"';
