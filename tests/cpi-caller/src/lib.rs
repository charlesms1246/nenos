//! Calls the program in the first account with the remaining accounts and the same data.
//! Used to check that instructions which must be top level refuse to run from here.
use solana_account_info::AccountInfo;
use solana_instruction::{AccountMeta, Instruction};
use solana_program_error::ProgramResult;
use solana_pubkey::Pubkey;

solana_program_entrypoint::entrypoint!(process);

fn process(_id: &Pubkey, accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
    let (program, rest) = accounts.split_first().unwrap();
    let metas = rest
        .iter()
        .map(|a| AccountMeta { pubkey: *a.key, is_signer: a.is_signer, is_writable: a.is_writable })
        .collect();
    let ix = Instruction { program_id: *program.key, accounts: metas, data: data.to_vec() };
    solana_cpi::invoke(&ix, rest)
}
