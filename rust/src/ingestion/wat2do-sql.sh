#!/bin/sh
# SQL for the ingestion agent: `wat2do-sql -c "..."`, or the statements on the input.
# `\restrict` makes psql refuse its own commands (\!, \copy, \i) until it is given
# this key again, which nobody ever sees.
case "$#:$1" in
0:) ;;
2:-c) ;;
*)
	echo 'usage: wat2do-sql -c "SQL", or the SQL on the input' >&2
	exit 2
	;;
esac
key=$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')
{
	printf '\\restrict %s\n' "$key"
	if [ "$#" = 2 ]; then printf '%s\n' "$2"; else cat; fi
} | psql -X -v ON_ERROR_STOP=1
