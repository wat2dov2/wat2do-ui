(() => {
  const entry = document.cookie.split(";").map(value => value.trim())
    .find(value => value.startsWith("ds_user_id="));
  const loggedIn = entry?.slice("ds_user_id=".length) || "";
  return /^[1-9][0-9]{0,31}$/.test(loggedIn) ? loggedIn : "";
})()