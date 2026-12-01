-- Undo 20261118000000_staff_move_unit.sql (people already moved stay where they are).
drop function if exists public.mh_staff_move_unit(uuid, uuid, text);
