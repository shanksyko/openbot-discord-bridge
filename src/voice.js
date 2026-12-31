const AUDIO_EXT = /\.(ogg|oga|mp3|wav|m4a|webm|aac)$/i;

export function isVoiceAttachment(attachment) {
  const type = String(attachment?.contentType || "").toLowerCase();
  const name = String(attachment?.name || "");
  return type.startsWith("audio/") || AUDIO_EXT.test(name);
}

export function voiceNote(paths = [], transcripts = []) {
  if (!paths.length) return "";
  const lines = ["Ha mensagem de voz ou audio anexado."];
  paths.forEach((item, index) => {
    const transcript = String(transcripts[index] || "").trim();
    if (transcript) {
      lines.push(`Transcricao de ${item}:`);
      lines.push(transcript);
    } else {
      lines.push(`Arquivo salvo, sem transcricao: ${item}`);
    }
  });
  return `${lines.join("\n")}\n`;
}
