import {
    AtSign,
    BarChart3,
    ExternalLink,
    Forward,
    Image as ImageIcon,
    Link2,
    MessageSquareReply,
    Paperclip,
    Pin,
    Sticker as StickerIcon,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { MessageImage, MessagePlayer } from '@/components/MessageMedia';
import { useFormatters } from '@/lib/format';
import { useI18n } from '@/lib/i18n/provider';

export interface ExtrasAttachment {
    id?: string;
    filename?: string;
    contentType?: string | null;
    size?: number | null;
    url?: string | null;
    width?: number | null;
    height?: number | null;
    description?: string | null;
}

export interface ExtrasEmbedField {
    name?: string;
    value?: string;
    inline?: boolean;
}

export interface ExtrasEmbed {
    kind?: string | null;
    title?: string | null;
    description?: string | null;
    url?: string | null;
    color?: number | null;
    footer?: { text?: string; icon_url?: string | null } | null;
    image?: { url?: string; width?: number | null; height?: number | null } | null;
    thumbnail?: { url?: string; width?: number | null; height?: number | null } | null;
    video?: { url?: string } | null;
    provider?: { name?: string | null; url?: string | null } | null;
    author?: { name?: string; url?: string | null } | null;
    fields?: ExtrasEmbedField[];
}

export interface ExtrasComponent {
    kind?: string;
    label?: string | null;
    url?: string | null;
    text?: string | null;
    alt?: string | null;
    filename?: string | null;
    proxyUrl?: string | null;
    contentType?: string | null;
    style?: number | null;
    disabled?: boolean;
    placeholder?: string | null;
    options?: Array<{ label?: string; value?: string; description?: string | null }>;
}

export interface ExtrasSticker {
    id?: string;
    name?: string;
    url?: string | null;
    format?: string;
}

export interface ExtrasPoll {
    question?: string | null;
    answers?: Array<{ id?: string; text?: string | null; emoji?: string | null; votes?: number | null }>;
    allowMultiselect?: boolean;
    finalized?: boolean | null;
}

export interface ExtrasReply {
    kind?: string;
    messageId?: string | null;
    username?: string | null;
    content?: string | null;
    attachments?: ExtrasAttachment[];
    embeds?: ExtrasEmbed[];
}

export interface ExtrasForwarded {
    content?: string | null;
    embeds?: ExtrasEmbed[];
    attachments?: ExtrasAttachment[];
    stickers?: ExtrasSticker[];
}

export interface ExtrasMentions {
    everyone?: boolean;
    users?: Array<{ id: string; username: string; bot?: boolean }>;
    roles?: string[];
    channels?: Array<{ id: string; name: string }>;
}

export interface ExtrasReaction {
    emoji?: string;
    emojiId?: string | null;
    animated?: boolean;
    count?: number;
}

export interface ExtrasFlags {
    pinned?: boolean;
    tts?: boolean;
    kindLabel?: string;
    webhookId?: string | null;
    application?: string | null;
}

export interface MessageExtrasData {
    links?: string[];
    embeds?: ExtrasEmbed[];
    components?: ExtrasComponent[];
    stickers?: ExtrasSticker[];
    poll?: ExtrasPoll | null;
    reply?: ExtrasReply | null;
    forwarded?: ExtrasForwarded[];
    mentions?: ExtrasMentions | null;
    reactions?: ExtrasReaction[];
    attachments?: ExtrasAttachment[];
    flags?: ExtrasFlags | null;
    suppressedEmbeds?: boolean;
}

function isSafeUrl(url: string | null | undefined): url is string {
    if (!url) return false;
    return /^https?:\/\//i.test(url);
}

function hostOf(url: string): string {
    try {
        return new URL(url).hostname.replace(/^www\./, '');
    } catch {
        return url;
    }
}

function formatBytes(size: number | null | undefined): string {
    if (typeof size !== 'number' || !Number.isFinite(size) || size <= 0) return '';
    if (size < 1024) return `${size} B`;
    if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
    return `${(size / 1024 / 1024).toFixed(1)} MB`;
}

function embedColor(color: number | null | undefined): string | undefined {
    if (typeof color !== 'number' || !Number.isFinite(color)) return undefined;
    const clamped = Math.max(0, Math.min(0xffffff, Math.floor(color)));
    return `#${clamped.toString(16).padStart(6, '0')}`;
}

function isImageType(contentType: string | null | undefined): boolean {
    return Boolean(contentType && contentType.toLowerCase().startsWith('image/'));
}

function isVideoType(contentType: string | null | undefined): boolean {
    return Boolean(contentType && contentType.toLowerCase().startsWith('video/'));
}

function isAudioType(contentType: string | null | undefined): boolean {
    return Boolean(contentType && contentType.toLowerCase().startsWith('audio/'));
}

/** Small labeled section inside the extras block. */
function ExtraSection({ icon, label, children }: { icon: ReactNode; label: string; children: ReactNode }) {
    return (
        <div className="msg-extra-section">
            <div className="msg-extra-label">
                {icon}
                <span>{label}</span>
            </div>
            {children}
        </div>
    );
}

function EmbedCard({ embed }: { embed: ExtrasEmbed }) {
    const { t } = useI18n();
    const color = embedColor(embed.color);
    const hasContent = Boolean(
        embed.title ||
        embed.description ||
        embed.author?.name ||
        (embed.fields && embed.fields.length > 0) ||
        embed.footer?.text,
    );
    if (!hasContent && !embed.image?.url && !embed.thumbnail?.url) return null;
    return (
        <div className="msg-embed" style={color ? { borderLeftColor: color } : undefined}>
            {embed.author?.name && (
                <div className="msg-embed-author">
                    {isSafeUrl(embed.author.url) ? (
                        <a href={embed.author.url} target="_blank" rel="noreferrer noopener">
                            {embed.author.name}
                        </a>
                    ) : (
                        <span>{embed.author.name}</span>
                    )}
                </div>
            )}
            <div className="msg-embed-main">
                <div className="msg-embed-body">
                    {embed.title &&
                        (isSafeUrl(embed.url) ? (
                            <a className="msg-embed-title" href={embed.url} target="_blank" rel="noreferrer noopener">
                                {embed.title}
                            </a>
                        ) : (
                            <strong className="msg-embed-title">{embed.title}</strong>
                        ))}
                    {embed.provider?.name && (
                        <div className="msg-embed-provider">
                            {isSafeUrl(embed.provider.url) ? (
                                <a href={embed.provider.url} target="_blank" rel="noreferrer noopener">
                                    {embed.provider.name}
                                </a>
                            ) : (
                                embed.provider.name
                            )}
                        </div>
                    )}
                    {embed.description && <p className="msg-embed-description">{embed.description}</p>}
                    {embed.fields && embed.fields.length > 0 && (
                        <div className="msg-embed-fields">
                            {embed.fields.map((field, index) => (
                                <div
                                    key={`${index}-${field.name ?? ''}`}
                                    className={
                                        field.inline ? 'msg-embed-field msg-embed-field-inline' : 'msg-embed-field'
                                    }
                                >
                                    {field.name && <span>{field.name}</span>}
                                    {field.value && <p>{field.value}</p>}
                                </div>
                            ))}
                        </div>
                    )}
                    {embed.image?.url && isSafeUrl(embed.image.url) && (
                        <a href={embed.image.url} target="_blank" rel="noreferrer noopener" className="msg-embed-image">
                            <MessageImage
                                src={embed.image.url}
                                alt={embed.title ?? embed.description ?? t('messages.attachment')}
                                width={embed.image.width ?? undefined}
                                height={embed.image.height ?? undefined}
                                loading="lazy"
                            />
                        </a>
                    )}
                    {embed.video?.url && isSafeUrl(embed.video.url) && (
                        <a
                            className="msg-embed-video-link"
                            href={embed.video.url}
                            target="_blank"
                            rel="noreferrer noopener"
                        >
                            <ExternalLink size={12} /> {hostOf(embed.video.url)}
                        </a>
                    )}
                </div>
                {embed.thumbnail?.url && isSafeUrl(embed.thumbnail.url) && (
                    <MessageImage
                        className="msg-embed-thumb"
                        src={embed.thumbnail.url}
                        alt=""
                        width={embed.thumbnail.width ?? undefined}
                        height={embed.thumbnail.height ?? undefined}
                        loading="lazy"
                    />
                )}
            </div>
            {embed.footer?.text && <div className="msg-embed-footer">{embed.footer.text}</div>}
        </div>
    );
}

function AttachmentList({ attachments }: { attachments: ExtrasAttachment[] }) {
    const { t } = useI18n();
    if (attachments.length === 0) return null;
    return (
        <div className="msg-attachments">
            {attachments.map((attachment, index) => {
                const url = isSafeUrl(attachment.url) ? attachment.url : null;
                const image =
                    isImageType(attachment.contentType) ||
                    (!attachment.contentType && /\.(png|jpe?g|gif|webp|avif|bmp)$/i.test(attachment.filename ?? ''));
                const video = isVideoType(attachment.contentType);
                const audio = isAudioType(attachment.contentType);
                if (image && url) {
                    return (
                        <a
                            key={`${index}-${attachment.filename ?? ''}`}
                            className="msg-attachment-image"
                            href={url}
                            target="_blank"
                            rel="noreferrer noopener"
                            title={attachment.description ?? attachment.filename}
                        >
                            <MessageImage
                                src={url}
                                alt={attachment.description ?? attachment.filename ?? t('messages.attachment')}
                                width={attachment.width ?? undefined}
                                height={attachment.height ?? undefined}
                                loading="lazy"
                            />
                            {attachment.filename && <span>{attachment.filename}</span>}
                        </a>
                    );
                }
                if (video && url) {
                    return (
                        <div key={`${index}-${attachment.filename ?? ''}`} className="msg-attachment-video">
                            <MessagePlayer
                                kind="video"
                                src={url}
                                label={attachment.filename ?? t('messages.attachment')}
                            />
                            {attachment.filename && <span>{attachment.filename}</span>}
                        </div>
                    );
                }
                if (audio && url) {
                    return (
                        <div key={`${index}-${attachment.filename ?? ''}`} className="msg-attachment-audio">
                            <MessagePlayer
                                kind="audio"
                                src={url}
                                label={attachment.filename ?? t('messages.attachment')}
                            />
                            {attachment.filename && <span>{attachment.filename}</span>}
                        </div>
                    );
                }
                return (
                    <div key={`${index}-${attachment.filename ?? ''}`} className="msg-attachment-file">
                        <Paperclip size={13} />
                        {url ? (
                            <a href={url} target="_blank" rel="noreferrer noopener">
                                {attachment.filename || t('messages.attachment')}
                            </a>
                        ) : (
                            <span>{attachment.filename || t('messages.attachment')}</span>
                        )}
                        <span className="msg-attachment-meta">
                            {attachment.contentType ? `${attachment.contentType}` : ''}
                            {attachment.size ? ` · ${formatBytes(attachment.size)}` : ''}
                        </span>
                    </div>
                );
            })}
        </div>
    );
}

function EmbedList({ embeds }: { embeds: ExtrasEmbed[] }) {
    const { t } = useI18n();
    if (embeds.length === 0) return null;
    return (
        <ExtraSection icon={<BarChart3 size={12} />} label={t('messages.embeds')}>
            <div className="msg-embeds">
                {embeds.map((embed, index) => (
                    <EmbedCard key={`${index}-${embed.url ?? embed.title ?? ''}`} embed={embed} />
                ))}
            </div>
        </ExtraSection>
    );
}

function ComponentList({ components }: { components: ExtrasComponent[] }) {
    const { t } = useI18n();
    if (components.length === 0) return null;
    const texts = components.filter((c) => c.kind === 'text' && c.text);
    const media = components.filter((c) => c.kind === 'media');
    const files = components.filter((c) => c.kind === 'file');
    const buttons = components.filter((c) => c.kind === 'button');
    const selects = components.filter((c) => c.kind === 'select');
    return (
        <ExtraSection icon={<ExternalLink size={12} />} label={t('messages.components')}>
            {texts.length > 0 && (
                <div className="msg-component-texts" aria-label={t('messages.componentText')}>
                    {texts.map((item, index) => (
                        <p key={index} className="msg-component-text">
                            {item.text}
                        </p>
                    ))}
                </div>
            )}
            {media.length > 0 && (
                <div className="msg-component-media" aria-label={t('messages.componentMedia')}>
                    {media.map((item, index) => {
                        const src = isSafeUrl(item.url) ? item.url : isSafeUrl(item.proxyUrl) ? item.proxyUrl : null;
                        const mime = (item.contentType || '').toLowerCase();
                        const isVideo = mime.startsWith('video/') || /\.(mp4|webm|mov|m4v)(\?|$)/i.test(item.url || '');
                        const alt =
                            item.alt ||
                            (mime ? `${t('messages.componentMedia')} (${mime})` : t('messages.componentMedia'));
                        if (!src) return <span key={index}>{alt}</span>;
                        if (isVideo) {
                            return (
                                <div key={`${index}-${src}`} className="msg-component-media-item">
                                    <MessagePlayer kind="video" src={src} preload="metadata" label={alt} />
                                </div>
                            );
                        }
                        if (!mime.startsWith('image/')) return <span key={index}>{alt}</span>;
                        return (
                            <a
                                key={`${index}-${src}`}
                                href={src}
                                target="_blank"
                                rel="noreferrer noopener"
                                className="msg-component-media-item"
                            >
                                <MessageImage src={src} alt={alt} loading="lazy" />
                            </a>
                        );
                    })}
                </div>
            )}
            {files.length > 0 && (
                <div className="msg-attachments">
                    {files.map((item, index) => (
                        <div key={`${index}-${item.url ?? item.filename ?? ''}`} className="msg-attachment-file">
                            <Paperclip size={13} />
                            {isSafeUrl(item.url) ? (
                                <a href={item.url} target="_blank" rel="noreferrer noopener">
                                    {item.filename || t('messages.attachment')}
                                </a>
                            ) : (
                                <span>{item.filename || t('messages.attachment')}</span>
                            )}
                            {item.contentType && <span className="msg-attachment-meta">{item.contentType}</span>}
                        </div>
                    ))}
                </div>
            )}
            {buttons.length > 0 && (
                <div className="msg-buttons">
                    {buttons.map((button, index) => {
                        const label = button.label || button.url || t('messages.button');
                        if (isSafeUrl(button.url)) {
                            return (
                                <a
                                    key={`${index}-${button.url}`}
                                    className="msg-button"
                                    href={button.url}
                                    target="_blank"
                                    rel="noreferrer noopener"
                                >
                                    <ExternalLink size={11} />
                                    {label}
                                </a>
                            );
                        }
                        return (
                            <span key={`${index}-${label}`} className="msg-button msg-button-static">
                                {label}
                            </span>
                        );
                    })}
                </div>
            )}
            {selects.map((select, index) => (
                <div key={`${index}-${select.placeholder ?? ''}`} className="msg-select">
                    {select.placeholder && <span className="msg-select-placeholder">{select.placeholder}</span>}
                    <ul>
                        {(select.options ?? []).map((option, optionIndex) => (
                            <li key={`${optionIndex}-${option.value ?? option.label ?? ''}`}>
                                <span>{option.label || option.value}</span>
                                {option.description && <small>{option.description}</small>}
                            </li>
                        ))}
                    </ul>
                </div>
            ))}
        </ExtraSection>
    );
}

function LinkList({ links }: { links: string[] }) {
    const { t } = useI18n();
    if (links.length === 0) return null;
    return (
        <ExtraSection icon={<Link2 size={12} />} label={t('messages.links')}>
            <div className="msg-links">
                {links.map((link) => (
                    <a key={link} className="msg-link" href={link} target="_blank" rel="noreferrer noopener">
                        <ExternalLink size={11} />
                        <span>{hostOf(link)}</span>
                        <small>{link}</small>
                    </a>
                ))}
            </div>
        </ExtraSection>
    );
}

function PollCard({ poll }: { poll: ExtrasPoll }) {
    const { t } = useI18n();
    const { formatNumber } = useFormatters();
    return (
        <ExtraSection icon={<BarChart3 size={12} />} label={t('messages.poll')}>
            <div className="msg-poll">
                <strong>{poll.question}</strong>
                <ol>
                    {(poll.answers ?? []).map((answer, index) => (
                        <li key={`${index}-${answer.id ?? answer.text ?? ''}`}>
                            <span>
                                {answer.emoji ? `${answer.emoji} ` : ''}
                                {answer.text}
                            </span>
                            {typeof answer.votes === 'number' && (
                                <small>{t('messages.pollVotes', { count: formatNumber(answer.votes) })}</small>
                            )}
                        </li>
                    ))}
                </ol>
            </div>
        </ExtraSection>
    );
}

function ReplyPreview({ reply }: { reply: ExtrasReply }) {
    const { t } = useI18n();
    return (
        <div className="msg-reply">
            <MessageSquareReply size={12} />
            <div>
                <strong>
                    {reply.kind === 'forward'
                        ? t('messages.forwardedFrom')
                        : t('messages.replyTo', { user: reply.username || t('messages.unknownUser') })}
                </strong>
                {reply.content && <p>{reply.content}</p>}
            </div>
        </div>
    );
}

function ForwardedList({ forwarded }: { forwarded: ExtrasForwarded[] }) {
    const { t } = useI18n();
    if (forwarded.length === 0) return null;
    return (
        <ExtraSection icon={<Forward size={12} />} label={t('messages.forwarded')}>
            <div className="msg-forwarded">
                {forwarded.map((snapshot, index) => (
                    <div key={index} className="msg-forwarded-card">
                        {snapshot.content && <p>{snapshot.content}</p>}
                        <EmbedList embeds={snapshot.embeds ?? []} />
                        <AttachmentList attachments={snapshot.attachments ?? []} />
                    </div>
                ))}
            </div>
        </ExtraSection>
    );
}

function MentionList({ mentions }: { mentions: ExtrasMentions }) {
    const { t } = useI18n();
    const users = mentions.users ?? [];
    const channels = mentions.channels ?? [];
    const roles = mentions.roles ?? [];
    if (!mentions.everyone && users.length === 0 && channels.length === 0 && roles.length === 0) return null;
    return (
        <ExtraSection icon={<AtSign size={12} />} label={t('messages.mentions')}>
            <div className="msg-mentions">
                {mentions.everyone && <span className="msg-mention">@everyone</span>}
                {users.map((user) => (
                    <span key={user.id} className="msg-mention">
                        @{user.username}
                    </span>
                ))}
                {channels.map((channel) => (
                    <span key={channel.id} className="msg-mention">
                        #{channel.name}
                    </span>
                ))}
                {roles.length > 0 && (
                    <span className="msg-mention">{t('messages.roleMentions', { count: roles.length })}</span>
                )}
            </div>
        </ExtraSection>
    );
}

function ReactionList({ reactions }: { reactions: ExtrasReaction[] }) {
    const { t } = useI18n();
    if (reactions.length === 0) return null;
    return (
        <div className="msg-reactions" role="group" aria-label={t('messages.reactions')}>
            {reactions.map((reaction, index) => (
                <span key={`${index}-${reaction.emojiId ?? reaction.emoji ?? ''}`} className="msg-reaction">
                    {reaction.emojiId ? (
                        <MessageImage
                            src={`https://cdn.discordapp.com/emojis/${reaction.emojiId}.${reaction.animated ? 'gif' : 'png'}`}
                            alt={reaction.emoji ?? ''}
                            width={14}
                            height={14}
                        />
                    ) : (
                        <span>{reaction.emoji}</span>
                    )}
                    {typeof reaction.count === 'number' && reaction.count > 1 && <small>{reaction.count}</small>}
                </span>
            ))}
        </div>
    );
}

/**
 * Renders everything a message carries besides its plain text: reply and
 * forward context, attachments (images inline), embeds, links, buttons, polls,
 * stickers, mentions and reactions.
 *
 * Shared by the archive and moderation pages so the two never disagree about
 * what a message contains. Returns null when there is nothing extra to show.
 */
export function MessageExtras({ extras }: { extras: MessageExtrasData | null | undefined }) {
    const { t } = useI18n();
    if (!extras) return null;

    const attachments = extras.attachments ?? [];
    const embeds = extras.embeds ?? [];
    const components = extras.components ?? [];
    const links = extras.links ?? [];
    const stickers = extras.stickers ?? [];
    const reactions = extras.reactions ?? [];
    const forwarded = extras.forwarded ?? [];
    const poll = extras.poll ?? null;
    const reply = extras.reply ?? null;
    const mentions = extras.mentions ?? null;
    const flags = extras.flags ?? null;

    const hasAny =
        attachments.length > 0 ||
        embeds.length > 0 ||
        components.length > 0 ||
        links.length > 0 ||
        stickers.length > 0 ||
        reactions.length > 0 ||
        forwarded.length > 0 ||
        Boolean(poll) ||
        Boolean(reply) ||
        Boolean(
            mentions &&
            ((mentions.users?.length ?? 0) > 0 ||
                mentions.everyone ||
                (mentions.roles?.length ?? 0) > 0 ||
                (mentions.channels?.length ?? 0) > 0),
        ) ||
        Boolean(flags && (flags.pinned || flags.tts)) ||
        Boolean(extras.suppressedEmbeds);

    if (!hasAny) return null;

    return (
        <div className="msg-extras">
            {(reply || flags?.pinned || flags?.tts) && (
                <div className="msg-extras-topline">
                    {reply && <ReplyPreview reply={reply} />}
                    {flags?.pinned && (
                        <span className="msg-flag">
                            <Pin size={11} /> {t('messages.pinned')}
                        </span>
                    )}
                    {flags?.tts && (
                        <span className="msg-flag">
                            <ImageIcon size={11} /> {t('messages.tts')}
                        </span>
                    )}
                </div>
            )}
            {forwarded.length > 0 && <ForwardedList forwarded={forwarded} />}
            <AttachmentList attachments={attachments} />
            {stickers.length > 0 && (
                <ExtraSection icon={<StickerIcon size={12} />} label={t('messages.stickers')}>
                    <div className="msg-stickers">
                        {stickers.map((sticker, index) => (
                            <span key={`${index}-${sticker.id ?? sticker.name ?? ''}`} className="msg-sticker">
                                {sticker.url && isSafeUrl(sticker.url) && (
                                    <MessageImage src={sticker.url} alt={sticker.name ?? ''} loading="lazy" />
                                )}
                                <span>{sticker.name}</span>
                            </span>
                        ))}
                    </div>
                </ExtraSection>
            )}
            <EmbedList embeds={embeds} />
            <ComponentList components={components} />
            {poll && <PollCard poll={poll} />}
            <LinkList links={links} />
            {mentions && <MentionList mentions={mentions} />}
            <ReactionList reactions={reactions} />
            {extras.suppressedEmbeds && components.length === 0 && embeds.length === 0 && (
                <p className="msg-suppressed-note">{t('messages.suppressedEmbeds')}</p>
            )}
        </div>
    );
}
