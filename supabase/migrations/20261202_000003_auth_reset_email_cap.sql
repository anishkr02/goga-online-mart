INSERT INTO settings (key, value, description) VALUES
  ('auth.reset_emails_per_hour', '3', 'Password reset emails per user per hour'),
  ('session.days', '30', 'Device session validity in days')
ON CONFLICT (key) DO NOTHING;
