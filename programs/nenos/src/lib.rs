use anchor_lang::prelude::*;
use anchor_lang::solana_program::instruction::{get_stack_height, TRANSACTION_LEVEL_STACK_HEIGHT};
use anchor_spl::token::{transfer_checked, TransferChecked};
use solana_instructions_sysvar::load_instruction_at_checked;

mod contexts;
mod state;
mod tree;

use contexts::*;
pub use state::*;
use tree::*;

declare_id!("2n89LukJqA5Q21o9RY8M7ebbFXLWgS2huLCUTbh74sDp");

#[cfg(all(feature = "mainnet", feature = "test-mint"))]
compile_error!("choose one of mainnet and test-mint");

#[cfg(feature = "mainnet")]
pub const USDC_MINT: Pubkey = pubkey!("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
#[cfg(feature = "test-mint")]
pub const USDC_MINT: Pubkey = pubkey!("AE4KE6UtQam7D9Z82vqsa2b5cCY83DcBtGsqkLiuhVRe");
#[cfg(not(any(feature = "mainnet", feature = "test-mint")))]
pub const USDC_MINT: Pubkey = pubkey!("4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU");

const LOAD_RECORD_SECONDS: i64 = 48 * 60 * 60;

#[program]
pub mod nenos {
    use super::*;

    pub fn init_config(ctx: Context<InitConfig>, admin: Pubkey, signer: Pubkey) -> Result<()> {
        ctx.accounts.config.set_inner(Config {
            admin,
            pending_admin: Pubkey::default(),
            signer,
            bump: ctx.bumps.config,
        });
        Ok(())
    }

    pub fn set_signer(ctx: Context<AdminOnly>, signer: Pubkey) -> Result<()> {
        ctx.accounts.config.signer = signer;
        Ok(())
    }

    /// Zero cancels.
    pub fn propose_admin(ctx: Context<AdminOnly>, new_admin: Pubkey) -> Result<()> {
        ctx.accounts.config.pending_admin = new_admin;
        Ok(())
    }

    pub fn accept_admin(ctx: Context<AcceptAdmin>) -> Result<()> {
        let config = &mut ctx.accounts.config;
        config.admin = config.pending_admin;
        config.pending_admin = Pubkey::default();
        Ok(())
    }

    /// Creates the organisation, its vault and seat 0. A zero `holder` leaves seat 0 empty.
    pub fn create_org(
        ctx: Context<CreateOrg>,
        org_id: u64,
        limit: u64,
        sign_max: u64,
        holder: Pubkey,
    ) -> Result<()> {
        ctx.accounts.org.set_inner(Org {
            org_id,
            owner: ctx.accounts.owner.key(),
            pending_owner: Pubkey::default(),
            next_seat: 1,
            bump: ctx.bumps.org,
        });
        let seat = &mut ctx.accounts.seat;
        seat.org = ctx.accounts.org.key();
        seat.limit = limit;
        seat.sign_max = sign_max;
        seat.can_manage = true;
        seat.active = true;
        seat.bump = ctx.bumps.seat;
        seat.place(holder, 0)
    }

    /// Remaining accounts: the parent's path. `signer_index` is the signer's
    /// place in it, ignored for the owner. The new seat starts empty.
    pub fn create_seat<'info>(
        ctx: Context<'info, CreateSeat<'info>>,
        limit: u64,
        sign_max: u64,
        can_manage: bool,
        signer_index: u8,
    ) -> Result<()> {
        let org = &mut ctx.accounts.org;
        let path = walk(org.key(), ctx.remaining_accounts)?;
        require!(path.len() < MAX_DEPTH, NenosError::TooDeep);
        require_active(&path)?;
        require!(path[0].can_manage, NenosError::ParentCannotManage);
        let signer = ctx.accounts.authority.key;
        if *signer != org.owner {
            require_manager(&path, signer_index, signer)?;
        }

        let seat = &mut ctx.accounts.seat;
        seat.org = org.key();
        seat.seat_id = org.next_seat;
        seat.parent = path[0].seat_id;
        seat.limit = limit;
        seat.sign_max = sign_max;
        seat.can_manage = can_manage;
        seat.active = true;
        seat.bump = ctx.bumps.seat;
        org.next_seat = org.next_seat.checked_add(1).ok_or(NenosError::Overflow)?;
        Ok(())
    }

    /// Remaining accounts: the seats above, from the parent to seat 0. None for the owner.
    /// A zero `holder` empties the seat. `until` is when their time ends, zero for no end.
    pub fn set_holder<'info>(
        ctx: Context<'info, EditSeat<'info>>,
        holder: Pubkey,
        until: i64,
        signer_index: u8,
    ) -> Result<()> {
        let a = ctx.accounts;
        require_above(
            &a.org,
            &a.seat,
            ctx.remaining_accounts,
            signer_index,
            a.authority.key,
        )?;
        a.seat.place(holder, until)
    }

    /// Remaining accounts as in `set_holder`. Only the given fields change.
    pub fn set_terms<'info>(
        ctx: Context<'info, EditSeat<'info>>,
        limit: Option<u64>,
        sign_max: Option<u64>,
        can_manage: Option<bool>,
        active: Option<bool>,
        until: Option<i64>,
        signer_index: u8,
    ) -> Result<()> {
        let a = ctx.accounts;
        require_above(
            &a.org,
            &a.seat,
            ctx.remaining_accounts,
            signer_index,
            a.authority.key,
        )?;
        let seat = &mut a.seat;
        seat.limit = limit.unwrap_or(seat.limit);
        seat.sign_max = sign_max.unwrap_or(seat.sign_max);
        seat.can_manage = can_manage.unwrap_or(seat.can_manage);
        seat.active = active.unwrap_or(seat.active);
        if let Some(until) = until {
            seat.require_in_time()?;
            seat.set_until(until)?;
        }
        Ok(())
    }

    /// Remaining accounts: the new parent's path (`new_path_len` seats), then the
    /// seats now above the moved seat (none for the owner). `signer_index` is the
    /// signer's place in the new parent's path.
    pub fn move_seat<'info>(
        ctx: Context<'info, EditSeat<'info>>,
        new_path_len: u8,
        signer_index: u8,
    ) -> Result<()> {
        let a = ctx.accounts;
        let (new_infos, old_infos) = ctx
            .remaining_accounts
            .split_at_checked(new_path_len as usize)
            .ok_or(NenosError::BadPath)?;
        let new_path = walk(a.org.key(), new_infos)?;
        require!(new_path.len() < MAX_DEPTH, NenosError::TooDeep);
        require_active(&new_path)?;
        require!(new_path[0].can_manage, NenosError::ParentCannotManage);
        require!(
            new_path.iter().all(|s| s.seat_id != a.seat.seat_id),
            NenosError::Loop
        );
        if *a.authority.key != a.org.owner {
            require_manager(&new_path, signer_index, a.authority.key)?;
            let signer_seat = new_path[signer_index as usize].seat_id;
            require!(
                walk_above(&a.seat, old_infos)?
                    .iter()
                    .any(|s| s.seat_id == signer_seat),
                NenosError::NotAllowed
            );
        }
        a.seat.parent = new_path[0].seat_id;
        Ok(())
    }

    /// Remaining accounts: the path from the target seat to seat 0, all writable.
    /// `signer_index` is the human's place in it, 0 for the target's own holder.
    pub fn load<'info>(
        ctx: Context<'info, LoadCard<'info>>,
        amount: u64,
        holder_seq: u16,
        signer_index: u8,
    ) -> Result<()> {
        let a = ctx.accounts;
        require_only_load(&a.instructions)?;
        // The card service must never be able to load alone, even if its key is placed in a seat.
        require_keys_neq!(a.human.key(), a.card_service.key(), NenosError::NotAllowed);
        require!(amount > 0, NenosError::ZeroAmount);
        require_keys_neq!(a.destination.key(), a.vault.key(), NenosError::PaysVault);

        let mut path = walk(a.org.key(), ctx.remaining_accounts)?;
        require_active(&path)?;
        let target = &path[0];
        require!(
            target.holder != Pubkey::default() && target.holder_seq == holder_seq,
            NenosError::HolderChanged
        );
        target.require_in_time()?;
        if signer_index == 0 {
            require_keys_eq!(a.human.key(), target.holder, NenosError::NotAllowed);
        } else {
            require_manager(&path, signer_index, a.human.key)?;
        }
        require!(
            path[signer_index as usize..]
                .iter()
                .all(|s| amount <= s.sign_max),
            NenosError::OverSignMax
        );

        let now = Clock::get()?.unix_timestamp;
        let month = month_of(now);
        let mut ids = [0; MAX_DEPTH];
        for (id, seat) in ids.iter_mut().zip(path.iter_mut()) {
            *id = seat.seat_id;
            seat.charge(amount, month)?;
            seat.exit(&crate::ID)?;
        }
        a.load.set_inner(Load {
            org: a.org.key(),
            pay_address: a.pay_address.key(),
            seat_id: ids[0],
            holder_seq,
            amount_left: amount,
            month,
            path: ids,
            path_len: path.len() as u8,
            created_at: now,
            bump: ctx.bumps.load,
        });

        let accounts = TransferChecked {
            from: a.vault.to_account_info(),
            mint: a.mint.to_account_info(),
            to: a.destination.to_account_info(),
            authority: a.org.to_account_info(),
        };
        pay_from_vault(&a.org, accounts, amount, a.mint.decimals)
    }

    /// Remaining accounts: the seats stored in the load record, in that order, all writable.
    /// The limit comes back only because the same amount of USDC does.
    pub fn return_load<'info>(ctx: Context<'info, ReturnLoad<'info>>, amount: u64) -> Result<()> {
        let a = ctx.accounts;
        require!(amount > 0, NenosError::ZeroAmount);
        a.load.amount_left = a
            .load
            .amount_left
            .checked_sub(amount)
            .ok_or(NenosError::OverReturn)?;

        let stored = &a.load.path[..a.load.path_len as usize];
        require!(
            ctx.remaining_accounts.len() == stored.len(),
            NenosError::BadPath
        );
        for (info, id) in ctx.remaining_accounts.iter().zip(stored) {
            let mut seat = Account::<Seat>::try_from(info)?;
            let expected = Pubkey::create_program_address(
                &[
                    b"seat",
                    a.load.org.as_ref(),
                    &id.to_le_bytes(),
                    &[seat.bump],
                ],
                &crate::ID,
            )
            .map_err(|_| NenosError::BadPath)?;
            require_keys_eq!(info.key(), expected, NenosError::BadPath);
            if seat.month == a.load.month {
                seat.spent = seat.spent.checked_sub(amount).ok_or(NenosError::Overflow)?;
                seat.exit(&crate::ID)?;
            }
        }

        transfer_checked(
            CpiContext::new(
                a.token_program.key(),
                TransferChecked {
                    from: a.source.to_account_info(),
                    mint: a.mint.to_account_info(),
                    to: a.vault.to_account_info(),
                    authority: a.source_authority.to_account_info(),
                },
            ),
            amount,
            a.mint.decimals,
        )
    }

    pub fn close_load(ctx: Context<CloseLoad>) -> Result<()> {
        let age = Clock::get()?
            .unix_timestamp
            .saturating_sub(ctx.accounts.load.created_at);
        require!(age >= LOAD_RECORD_SECONDS, NenosError::TooEarly);
        Ok(())
    }

    pub fn withdraw(ctx: Context<Withdraw>, amount: u64) -> Result<()> {
        let a = &ctx.accounts;
        let accounts = TransferChecked {
            from: a.vault.to_account_info(),
            mint: a.mint.to_account_info(),
            to: a.destination.to_account_info(),
            authority: a.org.to_account_info(),
        };
        pay_from_vault(&a.org, accounts, amount, a.mint.decimals)
    }

    /// Zero cancels.
    pub fn propose_owner(ctx: Context<ProposeOwner>, new_owner: Pubkey) -> Result<()> {
        ctx.accounts.org.pending_owner = new_owner;
        Ok(())
    }

    pub fn accept_owner(ctx: Context<AcceptOwner>) -> Result<()> {
        let org = &mut ctx.accounts.org;
        org.owner = org.pending_owner;
        org.pending_owner = Pubkey::default();
        Ok(())
    }
}

fn pay_from_vault<'info>(
    org: &Org,
    accounts: TransferChecked<'info>,
    amount: u64,
    decimals: u8,
) -> Result<()> {
    let seeds: &[&[u8]] = &[b"org", &org.org_id.to_le_bytes(), &[org.bump]];
    transfer_checked(
        CpiContext::new_with_signer(anchor_spl::token::ID, accounts, &[seeds]),
        amount,
        decimals,
    )
}

/// A call from another program has a higher stack height, so every load that can
/// run is visible in the transaction's own instruction list.
fn require_only_load(instructions: &AccountInfo) -> Result<()> {
    require!(
        get_stack_height() == TRANSACTION_LEVEL_STACK_HEIGHT,
        NenosError::LoadNotAlone
    );
    let mut loads = 0;
    let mut i = 0;
    while let Ok(ix) = load_instruction_at_checked(i, instructions) {
        if ix.program_id == crate::ID && ix.data.starts_with(instruction::Load::DISCRIMINATOR) {
            loads += 1;
        }
        i += 1;
    }
    require!(loads == 1, NenosError::LoadNotAlone);
    Ok(())
}
