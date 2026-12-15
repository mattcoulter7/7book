-- Previously authorized accounts only granted access to events on calendars they owned.
UPDATE google_calendar_connection SET needs_reconnect=true;
