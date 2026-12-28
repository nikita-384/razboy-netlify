// Old invitations point at /#room=…: send them straight to the game.
if (/(^#|&)room=/.test(location.hash)) location.replace('/play' + location.hash);
