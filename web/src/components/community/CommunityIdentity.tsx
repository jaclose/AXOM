import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { AtSign, Check, Pencil, UserRound } from "lucide-react";
import { joinCommunity, updateCommunityProfile, type CommunityProfile } from "../../lib/community/community";
import { settleWithinCeiling } from "../../lib/saveCeiling";
import { pushToast } from "../../lib/toast";
import { useUi } from "../../lib/uiStore";
import { GButton, GhostButton } from "../ui/primitives";
import { Modal } from "../ui/Modal";
import { retryCommunityProgress } from "./CommunityProgressSync";

export function communityInitials(label: string) {
  return label.trim().split(/\s+/).slice(0, 2).map(word => Array.from(word)[0]?.toUpperCase() ?? "").join("") || "?";
}

export function CommunityAvatar({ name, large = false }: { name: string; large?: boolean }) {
  return <span className={`community-avatar${large ? " large" : ""}`} aria-hidden="true">{communityInitials(name)}</span>;
}

export function CommunityPersonButton({ profile, name, onClick, avatar = true, className = "" }: {
  profile?: Pick<CommunityProfile, "display_name" | "handle"> & Partial<Pick<CommunityProfile, "bio">>;
  name?: string; onClick: () => void; avatar?: boolean; className?: string;
}) {
  const label = name || profile?.display_name || "Learner";
  const profileLabel = profile?.display_name || label;
  const previewId = useId();
  const [preview, setPreview] = useState(false);
  const [previewStyle, setPreviewStyle] = useState<CSSProperties>({ visibility: "hidden" });
  const buttonRef = useRef<HTMLButtonElement>(null);
  const previewRef = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    if (!preview) return;
    const placePreview = () => {
      const anchor = buttonRef.current?.getBoundingClientRect();
      const tip = previewRef.current?.getBoundingClientRect();
      if (!anchor || !tip) return;
      const below = anchor.bottom + 8;
      setPreviewStyle({
        left: Math.max(12, Math.min(anchor.left, window.innerWidth - tip.width - 12)),
        top: Math.max(12, below + tip.height > window.innerHeight - 12 ? anchor.top - tip.height - 8 : below),
      });
    };
    placePreview();
    window.addEventListener("resize", placePreview);
    window.addEventListener("scroll", placePreview, true);
    return () => {
      window.removeEventListener("resize", placePreview);
      window.removeEventListener("scroll", placePreview, true);
    };
  }, [preview]);
  return <button ref={buttonRef} type="button" className={`community-person-link ${className}`} onClick={() => { setPreview(false); onClick(); }} aria-label={`View ${profileLabel}'s profile`}
    aria-describedby={preview ? previewId : undefined}
    onMouseEnter={() => setPreview(true)} onMouseLeave={() => setPreview(false)}
    onFocus={() => setPreview(true)} onBlur={() => setPreview(false)} onKeyDown={event => { if (event.key === "Escape") setPreview(false); }}>
    {avatar && <CommunityAvatar name={label} />}
    <span className="community-person-label"><strong>{label}</strong>{profile && <small>@{profile.handle}</small>}</span>
    {preview && createPortal(<span ref={previewRef} id={previewId} role="tooltip" className="community-profile-preview" style={previewStyle}>
      <strong>{profileLabel}</strong>{profile && <small>@{profile.handle}</small>}
      {profile?.bio && <span>{profile.bio}</span>}<small>Open profile to see shared activity</small>
    </span>, document.body)}
  </button>;
}

/** Identity is edited in Community; all account sharing preferences stay in Settings. */
export function CommunityIdentityDialog({ accountId, profile, displayName, onClose, onSaved }: {
  accountId: string; profile?: CommunityProfile; displayName?: string; onClose: () => void; onSaved: (message: string) => void;
}) {
  const bioId = useId();
  const [handle, setHandle] = useState(profile?.handle ?? (displayName ?? "").trim().toLowerCase()
    .replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 30));
  const [name, setName] = useState(profile?.display_name ?? displayName ?? "");
  const [bio, setBio] = useState(profile?.bio ?? "");
  const [saving, setSaving] = useState(false);
  const [slow, setSlow] = useState(false);
  const [error, setError] = useState("");
  const mountedRef = useRef(true);
  useEffect(() => { mountedRef.current = true; return () => { mountedRef.current = false; }; }, []);

  // D13: the dialog never holds the learner while the server is quiet. Cancel
  // and close always work; the request carries on, and its outcome is still
  // reported after the dialog has closed. Save stays locked only while its own
  // request is out, so a second click cannot create a second profile.
  async function save() {
    if (saving) return;
    setSaving(true); setSlow(false); setError("");
    const request = profile
      ? updateCommunityProfile(accountId, { handle, displayName: name, bio })
      : joinCommunity(accountId, handle, name, bio).then(() => { void retryCommunityProgress(accountId); });
    try {
      if (await settleWithinCeiling(request) === "late") {
        if (mountedRef.current) setSlow(true);
        await request;
      }
      onSaved(profile ? "Your community profile is updated." : "Your community profile is ready.");
      if (mountedRef.current) onClose();
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "Your profile could not be saved. Your details are still here.";
      if (mountedRef.current) setError(message);
      else pushToast({ title: "Your community profile was not saved", body: message, tone: "warn", dedupe: "community-identity-save" });
    } finally {
      if (mountedRef.current) { setSaving(false); setSlow(false); }
    }
  }

  return <Modal title={profile ? "Edit community profile" : "Create your community profile"}
    onClose={onClose} className="community-dialog" bodyClassName="community-dialog-body">
    <form onSubmit={event => { event.preventDefault(); void save(); }}>
      <div className="community-identity-preview"><CommunityAvatar name={name || "You"} large />
        <div><strong>{name.trim() || "Your name"}</strong><small>@{handle || "your_handle"}</small></div>
      </div>
      <p className="sub">Choose the name people see beside your posts. A nickname is welcome.</p>
      <div className="community-fields">
        <label><span><UserRound size={14} aria-hidden="true" /> Display name</span>
          <input name="display-name" value={name} maxLength={80} required autoComplete="nickname" disabled={saving}
            onChange={event => setName(event.target.value)} /></label>
        <label><span><AtSign size={14} aria-hidden="true" /> Public handle</span>
          <input name="handle" value={handle} minLength={3} maxLength={30} pattern="[a-z0-9][a-z0-9_]{2,29}" required
            autoCapitalize="none" spellCheck={false} autoComplete="username" disabled={saving}
            onChange={event => setHandle(event.target.value.toLowerCase())} placeholder="your_handle" />
          <small>3–30 letters, numbers or underscores.</small></label>
      </div>
      <div className="community-textarea-field"><label htmlFor={bioId}>Biography</label>
        <textarea id={bioId} name="bio" value={bio} maxLength={240} rows={3} disabled={saving}
          placeholder="What are you learning? What would you like to study together?" onChange={event => setBio(event.target.value)} /></div>
      <span className="community-character-count">{bio.length}/240</span>
      <p className="sub">Your sharing choices are managed in account settings. Editing this profile does not change them.</p>
      {error && <p role="alert" className="community-error">{error}</p>}
      {slow && <p role="status" className="sub">The server has not answered yet. You can close this; AXOM will tell you when your profile is saved.</p>}
      <div className="community-form-actions">
        <GhostButton type="button" onClick={onClose}>Cancel</GhostButton>
        <GButton type="submit" variant="primary" disabled={saving || !name.trim()}>
          {profile ? <Check size={16} aria-hidden="true" /> : <Pencil size={16} aria-hidden="true" />}
          {saving ? "Saving…" : profile ? "Save profile" : "Create profile"}
        </GButton>
      </div>
    </form>
  </Modal>;
}

export function CommunitySettingsLink() {
  return <GhostButton onClick={() => useUi.getState().requestSettings("account")}>Account sharing settings</GhostButton>;
}
