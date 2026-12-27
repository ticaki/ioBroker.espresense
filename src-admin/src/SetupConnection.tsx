import React from 'react';
import { Alert, Box, Button, CircularProgress, TextField, Typography } from '@mui/material';
import { BIG, ChoiceCard } from './parts';
import type { SettingName, SetupModel } from './SetupModel';

/** Address of this ioBroker for the receivers, if the page was not opened on the same computer */
function ownAddress(): string | undefined {
    const { hostname } = window.location;
    return hostname && !['localhost', '127.0.0.1', '[::1]'].includes(hostname) ? hostname : undefined;
}

/** Step 1: which MQTT broker, and whether receivers were found with it */
export default function SetupConnection(props: { model: SetupModel }): React.JSX.Element {
    const { model: m } = props;
    const { t, facts } = m;
    const own = m.setting('MQTTUseServer') === true;
    const text = (name: SettingName): string => {
        const value = m.setting(name);
        return typeof value === 'string' || typeof value === 'number' ? String(value) : '';
    };
    const address = text('MQTTServerIp').trim();
    /** undefined = nothing entered yet, the default says nothing about the user */
    const [kind, setKind] = React.useState<'own' | 'other' | undefined>(own ? 'own' : address ? 'other' : undefined);
    const port = Number(text('MQTTServerPort'));
    const portOk = Number.isInteger(port) && port >= 1024 && port <= 65535;
    const complete =
        portOk && (own ? !!text('MQTTUsername').trim() && !!text('MQTTPassword') : kind === 'other' && !!address);
    /** the user changed the port on this page */
    const typed = React.useRef(false);
    const now = React.useRef(m);
    now.current = m;
    const choose = (next: 'own' | 'other'): void => {
        setKind(next);
        m.change('MQTTUseServer', next === 'own');
        if (next === 'own') {
            // the answer takes a moment: only what is in the fields then counts
            void m
                .suggestPort()
                .then(
                    free =>
                        free && now.current.mayProposePort(typed.current) && now.current.change('MQTTServerPort', free),
                );
        }
    };
    const field = (
        name: SettingName,
        label: string,
        options: { type?: string; helper?: string; error?: boolean; numeric?: boolean } = {},
    ): React.JSX.Element => (
        <TextField
            fullWidth
            size="small"
            label={label}
            type={options.type}
            error={options.error}
            helperText={options.helper}
            value={text(name)}
            onChange={e => {
                const { value } = e.target;
                typed.current ||= name === 'MQTTServerPort';
                m.change(name, options.numeric && /^\d+$/.test(value) ? Number(value) : value);
            }}
            onBlur={() => {
                // pasted with a space, but a password may contain one
                if (options.type !== 'password' && text(name) !== text(name).trim()) {
                    m.change(name, text(name).trim());
                }
            }}
            slotProps={{
                htmlInput: {
                    'data-testid': `setup-${name}`,
                    inputMode: options.numeric ? 'numeric' : undefined,
                    // these are not the credentials of the admin
                    autoComplete: options.type === 'password' ? 'new-password' : 'off',
                    autoCapitalize: 'off',
                },
            }}
        />
    );
    const unsaved = m.unsaved('MQTTUseServer', 'MQTTServerIp', 'MQTTServerPort', 'MQTTUsername', 'MQTTPassword');
    const names = facts.receivers.map(r => (r.online ? r.name : `${r.name} (${t('flOffline')})`)).join(', ');
    return (
        <>
            <Typography sx={{ mb: 1 }}>{t('suBrokerQuestion')}</Typography>
            <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: '1fr 1fr' }, gap: 1, mb: 2 }}>
                <ChoiceCard
                    title={t('suBrokerOwn')}
                    text={t('suBrokerOwnText')}
                    selected={kind === 'own'}
                    onClick={() => choose('own')}
                    testId="setup-broker-own"
                />
                <ChoiceCard
                    title={t('suBrokerOther')}
                    text={t('suBrokerOtherText')}
                    selected={kind === 'other'}
                    onClick={() => choose('other')}
                    testId="setup-broker-other"
                />
            </Box>
            {kind && (
                <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: '1fr 1fr' }, gap: 2 }}>
                    {kind === 'other' && field('MQTTServerIp', t('suBrokerAddress'))}
                    {field('MQTTServerPort', t('suBrokerPort'), {
                        numeric: true,
                        error: !portOk,
                        helper: portOk ? undefined : t('suBrokerPortRange'),
                    })}
                    {field('MQTTUsername', t('MQTTUsername'), {
                        helper: kind === 'own' ? t('suBrokerInvent') : t('suBrokerMayBeEmpty'),
                    })}
                    {field('MQTTPassword', t('MQTTPassword'), { type: 'password' })}
                </Box>
            )}
            {kind && unsaved && (
                <Alert
                    severity="info"
                    sx={{ mt: 2, alignItems: 'center' }}
                    data-testid="setup-unsaved"
                >
                    {t(complete ? 'suUnsaved' : 'suBrokerIncomplete')}
                    <Box sx={{ mt: 1 }}>
                        <Button
                            variant="contained"
                            sx={BIG}
                            disabled={!complete}
                            onClick={m.save}
                            data-testid="setup-save-connect"
                        >
                            {t('suSave')}
                        </Button>
                    </Box>
                </Alert>
            )}
            {!facts.alive ? (
                <Alert
                    severity="warning"
                    sx={{ mt: 2 }}
                >
                    {t('suNotRunning')}
                </Alert>
            ) : facts.connected && facts.receivers.length ? (
                <Alert
                    severity="success"
                    sx={{ mt: 2 }}
                    data-testid="setup-connected"
                >
                    {t(facts.receivers.length === 1 ? 'suConnectedOne' : 'suConnected', {
                        n: facts.receivers.length,
                        names,
                    })}
                </Alert>
            ) : (
                // without an address there is nothing to connect to
                (kind === 'own' || (kind === 'other' && !!address)) &&
                !unsaved && (
                    <Alert
                        severity={facts.connected ? 'info' : 'warning'}
                        icon={<CircularProgress size={22} />}
                        sx={{ mt: 2 }}
                        data-testid="setup-waiting"
                    >
                        {t(facts.connected ? 'suWaitReceivers' : 'suWaitConnection')}
                    </Alert>
                )
            )}
            {kind === 'own' && (
                <Box
                    sx={{ mt: 2 }}
                    data-testid="setup-own-broker"
                >
                    <Typography sx={{ fontWeight: 600 }}>{t('suEnterInReceiver')}</Typography>
                    <Typography variant="body2">
                        {t('suEnterValues', {
                            host: ownAddress() ?? t('suEnterHost'),
                            port: text('MQTTServerPort'),
                            user: text('MQTTUsername') || '…',
                        })}
                    </Typography>
                </Box>
            )}
            {m.panelsTab && (
                <Typography
                    variant="body2"
                    color="text.secondary"
                    sx={{ mt: 2 }}
                    data-testid="setup-panels-hint"
                >
                    {t('suPanelsToo')}
                </Typography>
            )}
        </>
    );
}
