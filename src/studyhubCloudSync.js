import { supabase } from "./supabase";

const TABLE = "studyhub_user_data";

export async function loadStudyHubDataFromCloud() {
  const { data: { user }, error: authError } = await supabase.auth.getUser();
  if (authError) throw authError;
  if (!user) throw new Error("You must be logged in to sync StudyHub data.");

  const { data, error } = await supabase
    .from(TABLE)
    .select("data")
    .eq("user_id", user.id)
    .maybeSingle();
  if (error) throw error;
  return data?.data || null;
}

export async function saveStudyHubDataToCloud(payload) {
  const { data: { user }, error: authError } = await supabase.auth.getUser();
  if (authError) throw authError;
  if (!user) throw new Error("You must be logged in to sync StudyHub data.");

  const { error } = await supabase
    .from(TABLE)
    .upsert({ user_id: user.id, data: payload, updated_at: new Date().toISOString() }, { onConflict: "user_id" });
  if (error) throw error;
}