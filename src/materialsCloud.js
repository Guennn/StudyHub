
import { supabase } from "./supabase";

// UPLOAD MATERIAL
export async function uploadMaterialToCloud(material) {
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();

  if (authError) throw authError;
  if (!user) throw new Error("Not logged in.");

  const file = material.file;

  if (!file) {
    throw new Error("Original file is missing.");
  }

  const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, "_");
  const storagePath = `${user.id}/${Date.now()}_${safeName}`;

  // Upload the original file to Supabase Storage
  const { error: uploadError } = await supabase.storage
    .from("studyhub-files")
    .upload(storagePath, file);

  if (uploadError) throw uploadError;

  // Save the material record to the database
  const { data, error: dbError } = await supabase
    .from("materials")
    .insert({
      user_id: user.id,
      filename: file.name,
      storage_path: storagePath,
      extracted_text: material.text || "",
      metadata: {
        name: material.name || file.name,
        fileType: file.type || "application/octet-stream",
        fileSize: file.size,
        subjectId: material.subjectId,
      },
    })
    .select()
    .single();

  // If the database insert fails, remove the uploaded file
  if (dbError) {
    await supabase.storage
      .from("studyhub-files")
      .remove([storagePath]);

    throw dbError;
  }

  return data;
}

// LOAD MATERIALS
export async function loadMaterialsFromCloud() {
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();

  if (authError) throw authError;
  if (!user) return [];

  const { data, error } = await supabase
    .from("materials")
    .select("*")
    .eq("user_id", user.id)
    .order("created_at", { ascending: true });

  if (error) throw error;

  return (data || []).map((row) => ({
    id: row.id,
    subjectId: row.metadata?.subjectId || "default",
    name: row.metadata?.name || row.filename || "Untitled Material",
    text: row.extracted_text || "",
    storage_path: row.storage_path,
    status: row.extracted_text?.trim() ? "ready" : "empty",
    cloud: true,
  }));
}

// DELETE ONE MATERIAL
export async function deleteMaterialFromCloud(id) {
  const { data: material, error: findError } = await supabase
    .from("materials")
    .select("storage_path")
    .eq("id", id)
    .single();

  if (findError) throw findError;

  // Delete the file from Storage first
  if (material.storage_path) {
    const { error: storageError } = await supabase.storage
      .from("studyhub-files")
      .remove([material.storage_path]);

    if (storageError) throw storageError;
  }

  // Delete the database record
  const { error: dbError } = await supabase
    .from("materials")
    .delete()
    .eq("id", id);

  if (dbError) throw dbError;
}

// DELETE ALL MATERIALS FOR A SUBJECT
export async function deleteSubjectMaterialsFromCloud(subjectId) {
  const materials = await loadMaterialsFromCloud();

  const matching = materials.filter(
    (material) => material.subjectId === subjectId,
  );

  for (const material of matching) {
    await deleteMaterialFromCloud(material.id);
  }
}
