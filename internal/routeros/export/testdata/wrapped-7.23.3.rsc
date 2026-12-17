/system script
add dont-require-permissions=no name=mv-push owner=admin policy=read,test \
    source=":local ruleRecs [:toarray \"\"]\
    \n:foreach i,v in=[/ip/firewall/filter print as-value] do={\
    \n  :local rec {\"ordinal\"=\$i; \"id\"=(\$v->\".id\"); \"comment\"=(\$v->\
    \"comment\"); \"chain\"=(\$v->\"chain\"); \"action\"=(\$v->\"action\"); \"\
    srcAddressList\"=(\$v->\"src-address-list\"); \"logPrefix\"=(\$v->\"log-pr\
    efix\"); \"dstPort\"=(\$v->\"dst-port\"); \"protocol\"=(\$v->\"protocol\")\
    ; \"log\"=(\$v->\"log\"); \"dstAddress\"=(\$v->\"dst-address\"); \"srcAddr\
    ess\"=(\$v->\"src-address\"); \"connectionState\"=(\$v->\"connection-state\
    \"); \"inInterface\"=(\$v->\"in-interface\"); \"inInterfaceList\"=(\$v->\"\
    in-interface-list\"); \"outInterface\"=(\$v->\"out-interface\"); \"disable\
    d\"=[/ip/firewall/filter get (\$v->\".id\") disabled]; \"dynamic\"=[/ip/fi\
    rewall/filter get (\$v->\".id\") dynamic]; \"packets\"=[/ip/firewall/filte\
    r get (\$v->\".id\") packets]; \"bytes\"=[/ip/firewall/filter get (\$v->\"\
    .id\") bytes]}\
    \n  :set ruleRecs (\$ruleRecs, {\$rec})\
    \n}\
    \n:local rulePayload [:serialize to=json value={\"kind\"=\"filter-rule\"; \
    \"page\"=1; \"pages\"=1; \"routerosVersion\"=[/system/resource get version\
    ]; \"wizardVersion\"=8; \"records\"=\$ruleRecs}]\
    \n:put \$rulePayload"
/ip firewall filter
add action=accept chain=input comment=est connection-state=\
    established,related,untracked
add chain=input
add action=accept chain=input protocol=icmp
add action=accept chain=input dst-port=22 in-interface="br lan" protocol=tcp \
    src-address=192.0.2.0/24
add action=accept chain=input dst-port=53,123 in-interface-list=!LAN \
    protocol=udp src-address=!198.51.100.7
add action=drop chain=forward disabled=yes dst-address=\
    203.0.113.1-203.0.113.9 out-interface=ether1 src-address-list=bad
add action=drop chain=forward comment="say \"hi\" \$x \\ caf\C3\A9"
add action=drop chain=forward connection-nat-state=!dstnat connection-state=\
    new in-interface-list=LAN src-address=192.0.2.7
add action=fasttrack-connection chain=forward connection-state=\
    established,related
add action=reject chain=forward dst-port=1000-2000 protocol=tcp reject-with=\
    tcp-reset
add action=accept chain=forward comment=\
    "defconf: accept established,related, untracked" connection-state=\
    established,related,untracked
add action=drop chain=forward comment="a long comment that runs on past the wi\
    dth of one exported line so that it has to be broken somewhere in the midd\
    le" in-interface="br lan"
