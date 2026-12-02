-- 051 UAT, 2 Dec: every common complaint brings standard work to the quotation. Complaints that had none get a
-- suggested service (only where none is set, so an administrator's choice is kept). Additive only.
INSERT INTO service (code, name_en, name_ar, category, standard_hours, labour_rate, is_quick) VALUES
 ('AC-CLEAN','A/C cleaning and disinfection','تنظيف وتعقيم المكيف','repair',1.0,160,false),
 ('BODY-EST','Body damage inspection and estimate','فحص أضرار الهيكل وتقدير التكلفة','repair',0.5,180,false),
 ('WHEEL-BAL','Wheel balancing (4 wheels)','موازنة الإطارات','tyre',0.5,120,false)
ON CONFLICT (code) DO NOTHING;
UPDATE customer_complaint cc SET service_id = s.id FROM (VALUES
  ('Bad smell from the A/C','AC-CLEAN'), ('Body damage or scratches','BODY-EST'), ('Steering wheel vibrates at speed','WHEEL-BAL')
) x(n, code) JOIN service s ON s.code = x.code
WHERE lower(cc.name_en) = lower(x.n) AND cc.service_id IS NULL;
