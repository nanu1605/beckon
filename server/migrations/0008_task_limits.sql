-- How many longer tasks the plans have, now that their cost is measured (decision 0018). The trial has the daily limits of Standard (0004).

UPDATE plans SET complex_tasks_a_day = 2 WHERE id IN ('trial', 'standard');
UPDATE plans SET complex_tasks_a_day = 8, hard_tasks_a_month = 30 WHERE id = 'premium';
