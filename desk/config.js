/* The Desk configuration.
   Leave both values empty and the discussion runs in preview mode: comments are saved in the
   visitor's own browser only. Paste in the Project URL and the anon public key from
   Supabase (Project Settings, API) to switch the live forum on. The anon key is designed to be
   public; the database rules in supabase/schema.sql are what keep it safe. */
window.DESK_CONFIG = {
  supabaseUrl: '',
  supabaseAnonKey: ''
};
