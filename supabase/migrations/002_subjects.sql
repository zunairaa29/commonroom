insert into public.subjects (code, name, department) values
  ('CS 101','Introduction to Programming','Computer Science'),
  ('CS 201','Data Structures & Algorithms','Computer Science'),
  ('CS 240','Database Systems','Computer Science'),
  ('CS 310','Operating Systems','Computer Science'),
  ('MATH 152','Calculus II','Mathematics'),
  ('MATH 221','Linear Algebra','Mathematics'),
  ('STAT 200','Probability & Statistics','Mathematics'),
  ('PHYS 180','Classical Mechanics','Physics & Sciences'),
  ('CHEM 110','General Chemistry','Physics & Sciences'),
  ('BIO 125','Cell Biology','Physics & Sciences'),
  ('ECON 101','Microeconomics','Economics & Business'),
  ('ECON 205','Econometrics','Economics & Business'),
  ('FIN 210','Corporate Finance','Economics & Business'),
  ('HIST 140','Modern World History','Humanities'),
  ('PSYC 105','Cognitive Psychology','Humanities'),
  ('WRIT 202','Academic Writing & Rhetoric','Humanities'),
  ('CS 201','CS 240','MATH 152')
on conflict (code) do nothing;
