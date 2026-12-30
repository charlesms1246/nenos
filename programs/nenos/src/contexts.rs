use anchor_lang::prelude::*;
use anchor_spl::{
    associated_token::AssociatedToken,
    token::{Mint, Token, TokenAccount},
};

use crate::{program::Nenos, state::*, USDC_MINT};

#[derive(Accounts)]
pub struct InitConfig<'info> {
    pub upgrade_authority: Signer<'info>,
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(init, payer = payer, space = 8 + Config::INIT_SPACE, seeds = [b"config"], bump)]
    pub config: Account<'info, Config>,
    #[account(constraint = program.programdata_address()? == Some(program_data.key()) @ NenosError::NotAllowed)]
    pub program: Program<'info, Nenos>,
    #[account(constraint = program_data.upgrade_authority_address == Some(upgrade_authority.key()) @ NenosError::NotAllowed)]
    pub program_data: Account<'info, ProgramData>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct AdminOnly<'info> {
    pub admin: Signer<'info>,
    #[account(mut, seeds = [b"config"], bump = config.bump, has_one = admin @ NenosError::NotAllowed)]
    pub config: Account<'info, Config>,
}

#[derive(Accounts)]
pub struct AcceptAdmin<'info> {
    pub pending_admin: Signer<'info>,
    #[account(mut, seeds = [b"config"], bump = config.bump, has_one = pending_admin @ NenosError::NotAllowed)]
    pub config: Account<'info, Config>,
}

#[derive(Accounts)]
#[instruction(org_id: u64)]
pub struct CreateOrg<'info> {
    pub owner: Signer<'info>,
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(init, payer = payer, space = 8 + Org::INIT_SPACE, seeds = [b"org", org_id.to_le_bytes().as_ref()], bump)]
    pub org: Box<Account<'info, Org>>,
    #[account(address = USDC_MINT)]
    pub mint: Box<Account<'info, Mint>>,
    // Anyone can create this token account first, so it must not have to be new.
    #[account(init_if_needed, payer = payer, associated_token::mint = mint, associated_token::authority = org)]
    pub vault: Box<Account<'info, TokenAccount>>,
    #[account(init, payer = payer, space = 8 + Seat::INIT_SPACE, seeds = [b"seat", org.key().as_ref(), 0u32.to_le_bytes().as_ref()], bump)]
    pub seat: Box<Account<'info, Seat>>,
    pub token_program: Program<'info, Token>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct CreateSeat<'info> {
    pub authority: Signer<'info>,
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(mut)]
    pub org: Account<'info, Org>,
    #[account(init, payer = payer, space = 8 + Seat::INIT_SPACE, seeds = [b"seat", org.key().as_ref(), org.next_seat.to_le_bytes().as_ref()], bump)]
    pub seat: Account<'info, Seat>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct EditSeat<'info> {
    pub authority: Signer<'info>,
    pub org: Account<'info, Org>,
    #[account(mut, has_one = org @ NenosError::BadPath)]
    pub seat: Account<'info, Seat>,
}

#[derive(Accounts)]
pub struct LoadCard<'info> {
    #[account(address = config.signer @ NenosError::NotAllowed)]
    pub card_service: Signer<'info>,
    pub human: Signer<'info>,
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    pub org: Box<Account<'info, Org>>,
    #[account(address = USDC_MINT)]
    pub mint: Box<Account<'info, Mint>>,
    #[account(mut, associated_token::mint = mint, associated_token::authority = org)]
    pub vault: Box<Account<'info, TokenAccount>>,
    /// CHECK: any wallet address. The program cannot tell whose it is.
    pub pay_address: UncheckedAccount<'info>,
    #[account(init_if_needed, payer = payer, associated_token::mint = mint, associated_token::authority = pay_address)]
    pub destination: Box<Account<'info, TokenAccount>>,
    #[account(init, payer = payer, space = 8 + Load::INIT_SPACE, seeds = [b"load", pay_address.key().as_ref()], bump)]
    pub load: Box<Account<'info, Load>>,
    /// CHECK: the address is fixed.
    #[account(address = solana_instructions_sysvar::ID)]
    pub instructions: UncheckedAccount<'info>,
    pub token_program: Program<'info, Token>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct ReturnLoad<'info> {
    pub source_authority: Signer<'info>,
    #[account(mut, token::mint = mint)]
    pub source: Box<Account<'info, TokenAccount>>,
    #[account(address = USDC_MINT)]
    pub mint: Box<Account<'info, Mint>>,
    #[account(mut, associated_token::mint = mint, associated_token::authority = load.org)]
    pub vault: Box<Account<'info, TokenAccount>>,
    #[account(mut)]
    pub load: Box<Account<'info, Load>>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct CloseLoad<'info> {
    #[account(mut, address = config.signer @ NenosError::NotAllowed)]
    pub card_service: Signer<'info>,
    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Account<'info, Config>,
    #[account(mut, close = card_service)]
    pub load: Account<'info, Load>,
}

#[derive(Accounts)]
pub struct Withdraw<'info> {
    pub owner: Signer<'info>,
    #[account(has_one = owner @ NenosError::NotAllowed)]
    pub org: Account<'info, Org>,
    #[account(address = USDC_MINT)]
    pub mint: Account<'info, Mint>,
    #[account(mut, associated_token::mint = mint, associated_token::authority = org)]
    pub vault: Account<'info, TokenAccount>,
    #[account(mut, token::mint = mint)]
    pub destination: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct ProposeOwner<'info> {
    pub owner: Signer<'info>,
    #[account(mut, has_one = owner @ NenosError::NotAllowed)]
    pub org: Account<'info, Org>,
}

#[derive(Accounts)]
pub struct AcceptOwner<'info> {
    pub pending_owner: Signer<'info>,
    #[account(mut, has_one = pending_owner @ NenosError::NotAllowed)]
    pub org: Account<'info, Org>,
}
