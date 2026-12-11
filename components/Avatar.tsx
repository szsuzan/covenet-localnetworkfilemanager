import type { SessionUser } from "./types";

export default function Avatar({
  user,
  className = "",
}: {
  user: SessionUser;
  className?: string;
}) {
  const classes = `avatar${className ? ` ${className}` : ""}`;
  if (user.avatarVersion > 0) {
    return (
      <img
        className={`${classes} avatar-img`}
        src={`/api/avatar/${user.id}?v=${user.avatarVersion}`}
        alt=""
      />
    );
  }
  return <span className={classes}>{(user.displayName || user.username).slice(0, 1)}</span>;
}
